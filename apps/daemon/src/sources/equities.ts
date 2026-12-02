/**
 * Equities worker (M2 — execution).
 *
 * Per tick, for each watchlist symbol on the user's primary broker:
 *   1. quote → build an equity MarketSnapshot (session/halt-aware);
 *   2. accumulate per-symbol price history in source_state;
 *   3. run the deterministic StrategyPlugins → pick the strongest signal;
 *   4. hand (signal, session, account, position, risk config) to the equity
 *      engine, which owns ALL risk gating (session, PDT, buying-power sizing,
 *      overnight, halt, fractional) — see @b1dz/equity-engine;
 *   5. submit the resulting order when execution is permitted.
 *
 * Execution rule: a *paper* broker always executes (it's fake money, the point
 * of paper mode). A *live* broker executes only when EQUITY_TRADE_EXECUTION is
 * on — mirroring DEX_TRADE_EXECUTION. Strategies stay signals-only; they never
 * see the broker.
 *
 * Credentials come from user_settings via loadUserConfig (sealed; readable only during an unlocked session)
 * and never live as plaintext globals.
 */
import type { SourceWorker, UserContext } from '../types.js';
import { STRATEGY_PLUGINS } from '@b1dz/source-strategies';
import {
  advis0rBuyOverlay,
  decideEquityOrder,
  countRecentDayTrades,
  DEFAULT_ADVIS0R_OVERLAY,
  type Advis0rOverlayConfig,
  type EquityRiskConfig,
} from '@b1dz/equity-engine';
import { createAdvis0rClient, reportAgeDays } from '@b1dz/advis0r-client';
import {
  getB1dzVersion,
  etParts,
  type MarketSnapshot,
  type Signal,
  type StrategyPlugin,
} from '@b1dz/core';
import { loadUserConfig, type UserConfig } from '../user-config.js';
import { primaryBroker, refreshOauthTokens, userBool } from '../brokers.js';
import { combineStrategies, forAssetClass, loadUserStrategies } from '../user-strategies.js';
import { logRaw } from './activity-log.js';

const POLL_INTERVAL_MS = 30_000;
const HISTORY_CAP = 120;
function riskConfig(cfg: UserConfig): EquityRiskConfig {
  return {
    perTradeUsd: cfg.getNumber('EQUITY_PER_TRADE_USD', 500)!,
    maxPositionUsd: cfg.getNumber('EQUITY_MAX_POSITION_USD', 2_000)!,
    allowOvernight: cfg.getBool('ALLOW_OVERNIGHT', false) ?? false,
    maxOvernightUsd: cfg.getNumber('MAX_OVERNIGHT_USD', 0)!,
    extendedHours: cfg.getBool('EQUITY_EXTENDED_HOURS', false) ?? false,
    minSignalStrength: cfg.getNumber('EQUITY_MIN_SIGNAL', 0.1)!,
    pdtGuardEnabled: cfg.getBool('EQUITY_PDT_GUARD', true) ?? true,
    closeBufferMin: cfg.getNumber('EQUITY_CLOSE_BUFFER_MIN', 15)!,
  };
}

function advis0rConfig(cfg: UserConfig): Advis0rOverlayConfig {
  return {
    enabled: userBool(cfg, 'ADVIS0R_OVERLAY', DEFAULT_ADVIS0R_OVERLAY.enabled),
    minScore: cfg.getNumber('ADVIS0R_MIN_SCORE', DEFAULT_ADVIS0R_OVERLAY.minScore)!,
    maxAgeDays: cfg.getNumber('ADVIS0R_MAX_AGE_DAYS', DEFAULT_ADVIS0R_OVERLAY.maxAgeDays)!,
  };
}

/**
 * One shared advis0r client (public, keyless research; the same report for
 * every user). 30 min cache, 8 s timeout, never throws: no report = neutral.
 */
const advis0r = createAdvis0rClient({ onError: (m) => logRaw(`[equities] ${m}`, 'equities') });

function watchlist(cfg: UserConfig): string[] {
  return (cfg.getPlain('EQUITY_WATCHLIST', 'SPY,AAPL,MSFT') ?? '')
    .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
}

interface SymbolState { history: { bid: number; ask: number; ts: number }[]; openedEtDate?: string; }
/** What advis0r said about a buy: shown in the UI next to the order. */
interface Advis0rNote { score: number | null; confidence: number | null; ageDays: number | null; multiplier: number; action: 'skip' | 'size'; reason: string; at: string; }
interface RecentOrder { at: string; symbol: string; side: string; status: string; executed: boolean; note: string; advis0r?: Advis0rNote; }

/** Pick the strongest signal across the given strategies for one snapshot. */
function strongestSignal(strategies: readonly Pick<StrategyPlugin, 'evaluate'>[], snap: MarketSnapshot, history: MarketSnapshot[]): Signal | null {
  let best: Signal | null = null;
  for (const s of strategies) {
    const sig = s.evaluate(snap, history);
    if (sig && (!best || sig.strength > best.strength)) best = sig;
  }
  return best;
}

export const equitiesWorker: SourceWorker = {
  id: 'equities',
  pollIntervalMs: POLL_INTERVAL_MS,
  hasCredentials(payload) {
    return !!payload?.enabled;
  },
  async tick(ctx: UserContext) {
    let cfg = await loadUserConfig(ctx.userId);
    const now = new Date();
    const nowIso = now.toISOString();
    const version = getB1dzVersion();
    const payload = ctx.payload as Record<string, unknown>;

    // Keep OAuth sessions alive 24/7 — before the trading gate, so linked
    // brokers don't expire even when execution is off.
    if (await refreshOauthTokens(ctx.userId, cfg)) cfg = await loadUserConfig(ctx.userId);

    if (!userBool(cfg, 'EQUITIES_ENABLED', false)) {
      await ctx.savePayload({ ...payload, enabled: false, daemon: { lastTickAt: nowIso, worker: 'equities', status: 'disabled', version } });
      return;
    }

    const broker = primaryBroker(cfg);
    if (!broker) {
      await ctx.savePayload({ ...payload, enabled: true, daemon: { lastTickAt: nowIso, worker: 'equities', status: 'idle', version }, note: 'no broker configured' });
      return;
    }

    const risk = riskConfig(cfg);
    const overlayCfg = advis0rConfig(cfg);
    const symbols = watchlist(cfg);
    const executionEnabled = userBool(cfg, 'EQUITY_TRADE_EXECUTION', false);
    const equityUsd = cfg.getNumber('EQUITY_ACCOUNT_EQUITY_USD'); // optional; enables PDT guard
    const shouldExecute = broker.paper || executionEnabled;
    const etDate = etParts(now).yyyymmdd;

    const watch = (payload.watch as Record<string, SymbolState>) ?? {};
    const dayTrades = (payload.dayTrades as number[]) ?? [];
    const recentOrders = (payload.recentOrders as RecentOrder[]) ?? [];
    const advis0rBySymbol = (payload.advis0r as Record<string, Advis0rNote>) ?? {};

    let buyingPowerUsd = 0;
    let positionsBySymbol = new Map<string, number>();
    try {
      const [bp, positions] = await Promise.all([broker.connector.buyingPowerUsd(), broker.connector.positions()]);
      buyingPowerUsd = bp;
      positionsBySymbol = new Map(positions.map((p) => [p.symbol.toUpperCase(), p.qty]));
    } catch (err) {
      await ctx.savePayload({ ...payload, enabled: true, brokers: { [broker.id]: { linked: false, reason: (err as Error).message.slice(0, 200) } }, daemon: { lastTickAt: nowIso, worker: 'equities', status: 'error', version } });
      return;
    }

    // The user's own enabled strategies replace the built-in set when present.
    const mine = forAssetClass(await loadUserStrategies(ctx.supabase, ctx.userId), 'equity');
    const strategies = mine.length ? [combineStrategies(mine)] : STRATEGY_PLUGINS;

    for (const symbol of symbols) {
      try {
        const [quote, session] = await Promise.all([broker.connector.quote(symbol), broker.connector.session(symbol)]);
        const st = watch[symbol] ?? { history: [] };
        st.history.push({ bid: quote.bid, ask: quote.ask, ts: quote.ts || now.getTime() });
        if (st.history.length > HISTORY_CAP) st.history = st.history.slice(-HISTORY_CAP);
        watch[symbol] = st;

        const toSnap = (h: { bid: number; ask: number; ts: number }): MarketSnapshot => ({
          exchange: broker.id, pair: symbol, bid: h.bid, ask: h.ask, bidSize: 0, askSize: 0, ts: h.ts,
          assetClass: 'equity', session, currency: 'USD', haltState: 'none',
        });
        const snaps = st.history.map(toSnap);
        const snap = snaps.at(-1)!;
        const signal = strongestSignal(strategies, snap, snaps.slice(0, -1));
        if (!signal) continue;

        // advis0r overlay — BUYS ONLY. Sells/exits never consult it, so they are
        // never blocked or shrunk. It can skip a buy on a fresh low score or
        // scale per-trade USD; the engine's position and buying-power caps
        // below still bound the size.
        let tradeRisk = risk;
        let a0: Advis0rNote | undefined;
        if (signal.side === 'buy' && overlayCfg.enabled) {
          const report = await advis0r.ticker(symbol);
          const ageDays = report ? reportAgeDays(report, now.getTime()) : null;
          const overlay = advis0rBuyOverlay(report ? { score: report.overallScore, confidence: report.confidence, ageDays } : null, overlayCfg);
          a0 = {
            score: report?.overallScore ?? null, confidence: report?.confidence ?? null,
            ageDays: ageDays === null ? null : Math.round(ageDays * 10) / 10,
            multiplier: overlay.multiplier, action: overlay.action, reason: overlay.reason, at: nowIso,
          };
          advis0rBySymbol[symbol] = a0;
          logRaw(`[equities] ${symbol} buy signal: ${overlay.reason}`, 'equities');
          if (overlay.action === 'skip') {
            // One log row per symbol until the reason changes, not one every tick.
            const last = [...recentOrders].reverse().find((o) => o.symbol === symbol);
            if (!(last && last.status === 'advis0r-skip' && last.note === overlay.reason)) {
              recentOrders.push({ at: nowIso, symbol, side: 'buy', status: 'advis0r-skip', executed: false, note: overlay.reason, advis0r: a0 });
            }
            continue;
          }
          if (overlay.multiplier !== 1) tradeRisk = { ...risk, perTradeUsd: risk.perTradeUsd * overlay.multiplier };
        }

        const qty = positionsBySymbol.get(symbol) ?? 0;
        const decision = decideEquityOrder({
          signal, symbol, session, haltState: 'none', lastPrice: quote.last || (quote.bid + quote.ask) / 2,
          account: { buyingPowerUsd, equityUsd, recentDayTrades: countRecentDayTrades(dayTrades, now.getTime()) },
          position: { qty, openedToday: st.openedEtDate === etDate },
          config: tradeRisk, supportsFractional: broker.supportsFractional, now,
        });

        if (decision.action === 'skip') continue;
        const a0Note = a0 && decision.order.side === 'buy' ? ` · ${a0.reason}` : '';
        const a0Field = a0 && decision.order.side === 'buy' ? { advis0r: a0 } : {};

        if (!shouldExecute) {
          recentOrders.push({ at: nowIso, symbol, side: decision.order.side, status: 'gated', executed: false, note: `${decision.reason}${a0Note} — live execution off (EQUITY_TRADE_EXECUTION)`, ...a0Field });
          continue;
        }

        const result = await broker.connector.placeOrder(decision.order);
        recentOrders.push({ at: nowIso, symbol, side: decision.order.side, status: result.status ?? (result.ok ? 'accepted' : 'failed'), executed: result.ok, note: result.ok ? `${decision.reason}${a0Note}`.slice(0, 240) : result.message.slice(0, 160), ...a0Field });

        if (result.ok) {
          if (decision.order.side === 'buy' && qty <= 0) {
            st.openedEtDate = etDate; // opened a new position today
          } else if (decision.order.side === 'sell') {
            if (st.openedEtDate === etDate) dayTrades.push(now.getTime()); // round-trip same day = day trade
            st.openedEtDate = undefined;
          }
        }
      } catch (err) {
        recentOrders.push({ at: nowIso, symbol, side: '-', status: 'error', executed: false, note: (err as Error).message.slice(0, 160) });
      }
    }

    while (recentOrders.length > 50) recentOrders.shift();
    const prunedDayTrades = dayTrades.filter((t) => t >= now.getTime() - 6 * 24 * 60 * 60 * 1000);

    await ctx.savePayload({
      ...payload,
      enabled: true,
      broker: broker.id,
      paper: broker.paper,
      executionEnabled,
      shouldExecute,
      buyingPowerUsd,
      watchlist: symbols,
      watch,
      dayTrades: prunedDayTrades,
      recentDayTrades: countRecentDayTrades(prunedDayTrades, now.getTime()),
      recentOrders,
      advis0r: Object.fromEntries(Object.entries(advis0rBySymbol).filter(([sym]) => symbols.includes(sym))),
      advis0rOverlay: overlayCfg,
      strategies: mine.length ? mine.map((s) => ({ id: s.id, name: s.name, source: 'user' })) : STRATEGY_PLUGINS.map((s) => ({ id: s.manifest.id, name: s.manifest.name, source: 'built-in' })),
      daemon: { lastTickAt: nowIso, worker: 'equities', status: 'running', version },
    });
  },
};
