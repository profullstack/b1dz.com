import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ASTRA_PAPER_PRESETS, PAPER_DAY_MS, PAPER_SYMBOLS, checkPaperAgent, completedPaperBars,
  paperSourceId, utcDay, type PaperBar,
} from '@b1dz/core/astra-paper';
import { fetchHistoricalCandles } from '@b1dz/source-crypto-trade';
import {
  activePaperPortfolioPages, PaperConflict, paperEntitledUsers, savePaperPortfolio,
} from '@b1dz/storage-supabase/astra-paper';

const CHECK_MS = 60_000;
const HEARTBEAT_MS = 5 * 60_000;
const presetBySource = new Map(ASTRA_PAPER_PRESETS.map((preset) => [paperSourceId(preset.id), preset]));

/** A single Kraken price history per daemon, shared across all paper agents. */
function dailyMarket() {
  let cache: PaperBar[] = [];
  return async (now: number) => {
    if (cache.at(-1)?.day === utcDay(now) - PAPER_DAY_MS) return cache;
    const [btc, eth] = await Promise.all(PAPER_SYMBOLS.map((symbol) => fetchHistoricalCandles('kraken', symbol, '1d', 721)));
    const adapt = (bars: typeof btc) => bars.map(({ time, close }) => ({ ts: time, close }));
    cache = completedPaperBars(adapt(btc), adapt(eth), now);
    return cache;
  };
}

export async function checkAstraPaperAgents(db: SupabaseClient, loadMarket: (now: number) => Promise<PaperBar[]>, now = Date.now()) {
  const yesterday = utcDay(now) - PAPER_DAY_MS;
  let market: Promise<PaperBar[]> | undefined;
  let checked = 0;

  for await (const page of activePaperPortfolioPages(db)) {
    const entitled = await paperEntitledUsers(db, [...new Set(page.map((row) => row.user_id))], now);
    for (const row of page) {
      const state = row.payload;
      const preset = presetBySource.get(row.source_id);
      if (!preset || !state?.enabled || !Number.isFinite(state.cursorDay)) continue;
      try {
        if (!entitled.has(row.user_id)) {
          await savePaperPortfolio(db, row.user_id, preset.id, { ...state, enabled: false }, row);
          continue;
        }
        const heartbeatDue = state.agent == null || now - state.agent.checkedAt >= HEARTBEAT_MS;
        if (!heartbeatDue && state.cursorDay >= yesterday) continue;
        market ??= loadMarket(now).catch((error) => {
          console.warn(`[astra-paper] market data unavailable: ${(error as Error).message}`);
          return [];
        });
        const next = checkPaperAgent(preset, state, await market, now);
        const changed = next.cursorDay !== state.cursorDay || next.agent?.status !== state.agent?.status;
        if (!heartbeatDue && !changed) continue;
        await savePaperPortfolio(db, row.user_id, preset.id, next, row);
        checked++;
      } catch (error) {
        // A concurrent pause or check won the compare-and-set. Its state stays authoritative.
        if (!(error instanceof PaperConflict)) console.error(`[astra-paper] ${preset.id} check failed: ${(error as Error).message}`);
      }
    }
  }
  return checked;
}

/** These agents need public prices and their user's paper ledger only. */
export function startAstraPaperAgents(db: SupabaseClient) {
  const loadMarket = dailyMarket();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const checked = await checkAstraPaperAgents(db, loadMarket);
      if (checked) console.log(`[astra-paper] checked ${checked} paper agent(s)`);
    } catch (error) {
      console.error(`[astra-paper] scan failed: ${(error as Error).message}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, CHECK_MS);
  return () => clearInterval(timer);
}
