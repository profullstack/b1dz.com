/**
 * Read-only account views for agents and the b1dz overlord browser extension:
 * P&L (realized by period, unrealized), the trading workers and their state,
 * balances per venue, recent trades and alerts. Served as MCP tools on
 * /api/agent/mcp (pnl_summary, trading_status, venue_balances, recent_trades,
 * recent_alerts). Nothing here writes, trades or unlocks anything.
 *
 * Data comes from the same place the dashboard reads: the daemon's runtime
 * source state (Redis) first, then the persisted source_state row. The pure
 * functions below take those payloads and are unit-tested without a database.
 */
import { getRuntimeSourceState } from '@b1dz/core';
import type { AuthedAgent } from './api-auth';
import { buildPriceOf, KRAKEN_NAME_MAP, parseBalances } from '@/app/console/format';

export const WORKERS = [
  { id: 'crypto-trade', label: 'Crypto momentum trader' },
  { id: 'crypto-arb', label: 'Crypto arbitrage' },
  { id: 'crypto-dca', label: 'Crypto DCA' },
  { id: 'equities', label: 'Stocks (equities)' },
  { id: 'pumpfun-trade', label: 'Pump.fun trader' },
  { id: 'arb-pipeline', label: 'Arb pipeline (observer)' },
] as const;

export type WorkerId = (typeof WORKERS)[number]['id'];
type Payload = Record<string, unknown>;
export type Sources = Partial<Record<WorkerId, { payload: Payload; updatedAt: string | null }>>;

const DAY_MS = 86_400_000;
/** A worker whose last tick is older than this is shown as stale. */
export const STALE_MS = 120_000;

export interface ClosedTrade {
  exchange: string;
  pair: string;
  strategyId?: string;
  entryPrice: number;
  exitPrice: number;
  volume: number;
  entryTime: number;
  exitTime: number;
  grossPnl?: number;
  fee: number;
  netPnl: number;
}

interface Position {
  exchange?: string;
  pair: string;
  entryPrice: number;
  currentPrice: number;
  volume: number;
  pnlPct?: number;
  pnlUsd: number;
  stopPrice?: number;
  elapsed?: string;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/** The crypto trader's live status block (tradeStatus; older payloads used `trade` or the root). */
export function tradeStatusOf(payload: Payload | null | undefined): Payload {
  if (!payload) return {};
  return ((payload.tradeStatus ?? payload.trade ?? payload) as Payload) || {};
}

export function closedTradesOf(payload: Payload | null | undefined): ClosedTrade[] {
  const ts = (payload?.tradeState as { closedTrades?: unknown } | undefined)?.closedTrades;
  if (!Array.isArray(ts)) return [];
  return ts.filter((t): t is ClosedTrade => !!t && typeof t === 'object' && Number.isFinite((t as ClosedTrade).exitTime));
}

export function positionsOf(payload: Payload | null | undefined): Position[] {
  const ts = tradeStatusOf(payload);
  const list = Array.isArray(ts.positions) ? (ts.positions as Position[]) : ts.position ? [{ exchange: 'kraken', ...(ts.position as Position) }] : [];
  return list.filter((p) => p && typeof p.pair === 'string');
}

/** Midnight of the day containing `nowMs`, in the caller's zone (`tzOffsetMinutes` as Date#getTimezoneOffset gives it). */
export function dayStart(nowMs: number, tzOffsetMinutes = 0): number {
  const local = nowMs - tzOffsetMinutes * 60_000;
  return local - (((local % DAY_MS) + DAY_MS) % DAY_MS) + tzOffsetMinutes * 60_000;
}

interface Bucket { netUsd: number; feesUsd: number; trades: number; wins: number; losses: number }
function bucket(trades: ClosedTrade[]): Bucket {
  const b: Bucket = { netUsd: 0, feesUsd: 0, trades: 0, wins: 0, losses: 0 };
  for (const t of trades) {
    b.netUsd += num(t.netPnl);
    b.feesUsd += num(t.fee);
    b.trades += 1;
    if (num(t.netPnl) > 0) b.wins += 1;
    else if (num(t.netPnl) < 0) b.losses += 1;
  }
  return { ...b, netUsd: round(b.netUsd), feesUsd: round(b.feesUsd) };
}

/** Earnings and losses: realized by period from closed trades, unrealized from open positions, plus a daily series. */
export function pnlSummary(tradePayload: Payload | null, nowMs: number, tzOffsetMinutes = 0, days = 30) {
  const closed = closedTradesOf(tradePayload);
  const ts = tradeStatusOf(tradePayload);
  const today = dayStart(nowMs, tzOffsetMinutes);
  const since = (d: number) => closed.filter((t) => t.exitTime >= today - (d - 1) * DAY_MS);

  const all = bucket(closed);
  // The engine keeps a running lifetime total that outlives its closed-trade window; prefer it.
  if (Number.isFinite(ts.cumulativePnl)) all.netUsd = round(ts.cumulativePnl as number);
  if (Number.isFinite(ts.cumulativeFees)) all.feesUsd = round(ts.cumulativeFees as number);

  const positions = positionsOf(tradePayload);
  let unrealizedUsd = 0;
  let notional = 0;
  for (const p of positions) {
    if (num(p.entryPrice) <= 0 || num(p.volume) <= 0) continue;
    unrealizedUsd += num(p.pnlUsd);
    notional += p.entryPrice * p.volume;
  }

  const series: { day: string; netUsd: number; trades: number }[] = [];
  const span = Math.max(1, Math.min(365, Math.floor(days)));
  for (let i = span - 1; i >= 0; i--) {
    const start = today - i * DAY_MS;
    const inDay = closed.filter((t) => t.exitTime >= start && t.exitTime < start + DAY_MS);
    series.push({ day: new Date(start - tzOffsetMinutes * 60_000).toISOString().slice(0, 10), netUsd: round(inDay.reduce((s, t) => s + num(t.netPnl), 0)), trades: inDay.length });
  }

  return {
    currency: 'USD',
    realized: { today: bucket(since(1)), d7: bucket(since(7)), d30: bucket(since(30)), all },
    engineToday: {
      pnlUsd: Number.isFinite(ts.dailyPnl) ? round(ts.dailyPnl as number) : null,
      pnlPct: Number.isFinite(ts.dailyPnlPct) ? round(ts.dailyPnlPct as number) : null,
      feesUsd: Number.isFinite(ts.dailyFees) ? round(ts.dailyFees as number) : null,
      lossLimitHit: ts.dailyLossLimitHit === true,
    },
    unrealized: { usd: round(unrealizedUsd), pct: notional > 0 ? round((unrealizedUsd / notional) * 100) : 0, openPositions: positions.length, notionalUsd: round(notional) },
    series,
    asOf: new Date(nowMs).toISOString(),
    note: 'Crypto engine trades. Realized = closed trades after fees; unrealized = open positions at the last price. "all" uses the engine lifetime total when it has one.',
  };
}

/** Each worker's state: running, locked (needs "Unlock trading" in /settings), error, disabled, idle, stale or off. */
export function workerStatus(sources: Sources, nowMs: number) {
  const workers = WORKERS.map(({ id, label }) => {
    const src = sources[id];
    if (!src) return { id, label, status: 'off' as string, enabled: false, lastTickAt: null as string | null, ageSec: null as number | null, lockReason: null as string | null, version: null as string | null };
    const d = (src.payload.daemon ?? {}) as { status?: string; lastTickAt?: string; lockReason?: string | null; version?: string };
    const last = d.lastTickAt ?? src.updatedAt;
    const lastMs = last ? Date.parse(last) : NaN;
    const ageMs = Number.isFinite(lastMs) ? nowMs - lastMs : null;
    const enabled = src.payload.enabled !== false;
    let status = d.status ?? (enabled ? 'unknown' : 'disabled');
    if (!enabled && status !== 'locked') status = 'disabled';
    else if (status === 'running' && ageMs !== null && ageMs > STALE_MS) status = 'stale';
    return {
      id,
      label,
      status,
      enabled,
      lastTickAt: last ?? null,
      ageSec: ageMs === null ? null : Math.max(0, Math.round(ageMs / 1000)),
      lockReason: status === 'locked' ? d.lockReason ?? 'locked: unlock to resume' : null,
      version: d.version ?? null,
    };
  });
  const ts = tradeStatusOf(sources['crypto-trade']?.payload);
  const locked = workers.some((w) => w.status === 'locked');
  return {
    workers,
    locked,
    unlockUrl: locked ? 'https://b1dz.com/settings' : null,
    daemonOnline: workers.some((w) => w.ageSec !== null && w.ageSec * 1000 < STALE_MS),
    engine: {
      lastSignal: (ts.lastSignal as string | null | undefined) ?? null,
      dailyLossLimitHit: ts.dailyLossLimitHit === true,
      eligiblePairs: Number.isFinite(ts.eligiblePairs) ? (ts.eligiblePairs as number) : null,
      exchanges: Array.isArray(ts.exchangeStates) ? (ts.exchangeStates as { exchange: string; readyPairs: number; openPositions: number; blockedReason: string | null }[]).map((e) => ({ exchange: e.exchange, readyPairs: e.readyPairs, openPositions: e.openPositions, blockedReason: e.blockedReason ?? null })) : [],
    },
    asOf: new Date(nowMs).toISOString(),
  };
}

const VENUE_FIELDS: { venue: string; field: string; names?: Record<string, string> }[] = [
  { venue: 'kraken', field: 'krakenBalance', names: KRAKEN_NAME_MAP },
  { venue: 'binance-us', field: 'binanceBalance' },
  { venue: 'coinbase', field: 'coinbaseBalance' },
  { venue: 'gemini', field: 'geminiBalance' },
];
const ERROR_KEY: Record<string, string[]> = { kraken: ['kraken'], 'binance-us': ['binance', 'binance-us', 'binanceus'], coinbase: ['coinbase'], gemini: ['gemini'] };

/** Balances per exchange (and DEX wallet), valued in USD at the latest prices the daemon has. */
export function venueBalances(arbPayload: Payload | null, tradePayload: Payload | null, nowMs: number, dustUsd = 1) {
  const prices = (arbPayload?.prices as { exchange: string; pair: string; bid: number }[] | undefined) ?? [];
  const priceOf = buildPriceOf(prices);
  for (const p of positionsOf(tradePayload)) {
    const base = p.pair.split(/[-/]/)[0];
    if (!priceOf[base] && num(p.currentPrice) > 0) priceOf[base] = p.currentPrice;
  }
  const errors = (arbPayload?.exchangeErrors ?? {}) as Record<string, string | null>;
  const venues = VENUE_FIELDS.map(({ venue, field, names }) => {
    const raw = arbPayload?.[field] as Record<string, string> | undefined;
    const holdings = parseBalances(raw, priceOf, names)
      .filter((h) => h.isStable || h.usdValue >= dustUsd)
      .map((h) => ({ asset: h.asset, amount: h.amount, usd: round(h.usdValue), priced: h.isStable || h.unitPrice > 0 }))
      .sort((a, b) => b.usd - a.usd);
    const error = ERROR_KEY[venue].map((k) => errors[k]).find((e) => typeof e === 'string' && e) ?? null;
    return { venue, connected: raw !== undefined, totalUsd: round(holdings.reduce((s, h) => s + h.usd, 0)), holdings, error };
  });
  const dex = ((tradeStatusOf(tradePayload).dexBalances as { venue: string; usdc: number }[] | undefined) ?? []).map((d) => ({
    venue: d.venue, connected: true, totalUsd: round(num(d.usdc)), holdings: [{ asset: 'USDC', amount: num(d.usdc), usd: round(num(d.usdc)), priced: true }], error: null as string | null,
  }));
  const all = [...venues, ...dex];
  return { venues: all, totalUsd: round(all.reduce((s, v) => s + v.totalUsd, 0)), asOf: new Date(nowMs).toISOString(), note: 'Unpriced assets count as $0. Dust under $1 is hidden.' };
}

/** Closed crypto trades (newest first), recent stock orders, and agent buys still waiting in the queue. */
export function recentTrades(sources: Sources, queue: unknown[], limit = 25) {
  const n = Math.max(1, Math.min(200, Math.floor(limit) || 25));
  const closed = closedTradesOf(sources['crypto-trade']?.payload)
    .slice()
    .sort((a, b) => b.exitTime - a.exitTime)
    .slice(0, n)
    .map((t) => ({
      exchange: t.exchange, pair: t.pair, strategy: t.strategyId ?? null, entryPrice: t.entryPrice, exitPrice: t.exitPrice, volume: t.volume,
      netUsd: round(num(t.netPnl)), feeUsd: round(num(t.fee)), openedAt: new Date(t.entryTime).toISOString(), closedAt: new Date(t.exitTime).toISOString(),
    }));
  const stockOrders = ((sources.equities?.payload.recentOrders as Record<string, unknown>[] | undefined) ?? []).slice(-n).reverse();
  const pending = (queue as { pair?: string; usd?: number; side?: string; enqueuedAt?: string; exchange?: string | null }[]).map((q) => ({ pair: q.pair, usd: q.usd, side: q.side ?? 'buy', exchange: q.exchange ?? null, enqueuedAt: q.enqueuedAt }));
  return { closed, stockOrders, pendingAgentOrders: pending };
}

/** The newest alerts the daemon raised, plus the crypto engine's activity log tail. */
export function alertsView(rows: { source_id: string; level: string; payload: unknown; at: string }[], tradePayload: Payload | null, limit = 20) {
  const n = Math.max(1, Math.min(100, Math.floor(limit) || 20));
  const alerts = rows.slice(0, n).map((r) => {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    const text = String(p.title ?? p.message ?? p.text ?? p.summary ?? JSON.stringify(p)).slice(0, 300);
    return { at: r.at, level: r.level, source: r.source_id, text };
  });
  const log = ((tradePayload?.activityLog as { at: string; text: string }[] | undefined) ?? []).slice(-n).reverse();
  return { alerts, activity: log };
}

// ── data access ──────────────────────────────────────────────────────────

/** Every worker's payload for this user: runtime cache first, the persisted row second. */
export async function loadSources(agent: AuthedAgent): Promise<Sources> {
  const ids = WORKERS.map((w) => w.id);
  const { data } = await agent.admin.from('source_state').select('source_id, payload, updated_at').eq('user_id', agent.userId).in('source_id', ids);
  const rows = new Map(((data ?? []) as { source_id: WorkerId; payload: Payload; updated_at: string | null }[]).map((r) => [r.source_id, r]));
  const out: Sources = {};
  await Promise.all(ids.map(async (id) => {
    const live = await getRuntimeSourceState<Payload>(agent.userId, id).catch(() => null);
    const row = rows.get(id);
    if (live) out[id] = { payload: live, updatedAt: row?.updated_at ?? null };
    else if (row?.payload) out[id] = { payload: row.payload, updatedAt: row.updated_at };
  }));
  return out;
}

export async function loadAgentQueue(agent: AuthedAgent): Promise<unknown[]> {
  const { data } = await agent.admin.from('source_state').select('payload').eq('user_id', agent.userId).eq('source_id', 'agent-orders').maybeSingle();
  return ((data?.payload as { queue?: unknown[] } | undefined)?.queue ?? []) as unknown[];
}

export async function loadAlerts(agent: AuthedAgent, limit = 20) {
  const { data } = await agent.admin.from('alerts').select('source_id, level, payload, at').eq('user_id', agent.userId).order('at', { ascending: false }).limit(Math.max(1, Math.min(100, limit)));
  return (data ?? []) as { source_id: string; level: string; payload: unknown; at: string }[];
}

/** The user's own strategies switched on to run live (tsp:<id> installs), by name. */
export async function loadLiveStrategies(agent: AuthedAgent) {
  const { data } = await agent.admin.from('user_installed_plugins').select('plugin_id, status, updated_at').eq('user_id', agent.userId);
  const installs = ((data ?? []) as { plugin_id: string; status: string; updated_at: string }[]).filter((r) => r.plugin_id.startsWith('tsp:'));
  if (installs.length === 0) return [];
  const ids = installs.map((r) => r.plugin_id.slice(4));
  const { data: strategies } = await agent.admin.from('user_strategies').select('id, name, asset_classes').in('id', ids);
  const byId = new Map(((strategies ?? []) as { id: string; name: string; asset_classes: string[] }[]).map((s) => [s.id, s]));
  return installs.map((r) => {
    const s = byId.get(r.plugin_id.slice(4));
    return { id: r.plugin_id, name: s?.name ?? r.plugin_id, assetClasses: s?.asset_classes ?? [], status: r.status, updatedAt: r.updated_at };
  });
}
