import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchCloses } from '@/lib/strategy-closes';
import {
  ASTRA_PAPER_PRESETS, PAPER_DAY_MS, PAPER_SYMBOLS,
  advancePaperPortfolio, completedPaperBars, openPaperPortfolio, resumePaperPortfolio, utcDay,
  type PaperBar, type PaperPortfolio, type PaperPreset, type PaperPresetId,
} from './astra-paper';

const sourceId = (id: PaperPresetId) => `astra-paper:${id}`;
const sources = ASTRA_PAPER_PRESETS.map(({ id }) => sourceId(id));

interface PaperRow { source_id: string; updated_at: string; payload: PaperPortfolio }
type Rows = Map<string, PaperRow>;

export class PaperConflict extends Error {}

async function loadRows(db: SupabaseClient, userId: string): Promise<Rows> {
  const { data, error } = await db.from('source_state').select('source_id, payload, updated_at')
    .eq('user_id', userId).in('source_id', sources).returns<PaperRow[]>();
  if (error) throw new Error(`Read paper portfolios: ${error.message}`);
  return new Map((data ?? []).map((row) => [row.source_id, row]));
}

export async function updatePaperPortfolio(
  db: SupabaseClient, userId: string, preset: PaperPreset, action: 'enable' | 'pause', now = Date.now(),
): Promise<PaperPortfolio | null> {
  const row = (await loadRows(db, userId)).get(sourceId(preset.id));
  if (action === 'pause' && !row) return null;
  const state = row?.payload ?? openPaperPortfolio(now);
  if (action === 'enable') {
    const enabled = resumePaperPortfolio(state, now);
    if (!row || enabled !== state) await savePaperPortfolio(db, userId, preset.id, enabled, row);
    return enabled;
  }
  if (!state.enabled) return state;
  // The sync cursor is advanced separately. A pause always takes effect even
  // with a stale or unavailable market feed.
  const paused = { ...state, enabled: false };
  await savePaperPortfolio(db, userId, preset.id, paused, row);
  return paused;
}

async function savePaperPortfolio(db: SupabaseClient, userId: string, id: PaperPresetId, payload: PaperPortfolio, old?: PaperRow) {
  const previous = old ? Date.parse(old.updated_at) : 0;
  const updatedAt = new Date(Math.max(Date.now(), previous + 1)).toISOString();
  const values = { payload, updated_at: updatedAt };
  const query = old
    ? db.from('source_state').update(values).eq('user_id', userId).eq('source_id', sourceId(id)).eq('updated_at', old.updated_at)
    : db.from('source_state').upsert({ ...values, user_id: userId, source_id: sourceId(id) }, { onConflict: 'user_id,source_id', ignoreDuplicates: true });
  const { data, error } = await query.select('source_id').maybeSingle();
  if (error) throw new Error(`Save paper portfolio: ${error.message}`);
  if (!data) throw new PaperConflict('The paper portfolio changed. Refresh and try again.');
}

async function loadMarketBars(now: number): Promise<PaperBar[]> {
  const start = utcDay(now) - PAPER_DAY_MS * 719;
  const [btc, eth] = await Promise.all([
    fetchCloses(PAPER_SYMBOLS[0], start, now),
    fetchCloses(PAPER_SYMBOLS[1], start, now),
  ]);
  return completedPaperBars(btc, eth, now);
}

export async function paperPortfolios(db: SupabaseClient, userId: string, sync: boolean, now = Date.now()) {
  const rows = await loadRows(db, userId);
  const yesterday = utcDay(now) - PAPER_DAY_MS;
  const pending = sync && [...rows.values()].some(({ payload }) => payload.enabled && payload.cursorDay < yesterday);
  const bars = pending ? await loadMarketBars(now) : [];
  let delayed = false;

  const portfolios = await Promise.all(ASTRA_PAPER_PRESETS.map(async (preset) => {
    const row = rows.get(sourceId(preset.id));
    if (!row) return { id: preset.id, state: null };
    let state = row.payload;
    if (pending && state.enabled && state.cursorDay < yesterday) {
      const advanced = advancePaperPortfolio(preset, state, bars);
      if (advanced !== state) {
        try {
          await savePaperPortfolio(db, userId, preset.id, advanced, row);
          state = advanced;
        } catch (error) {
          if (!(error instanceof PaperConflict)) throw error;
          state = (await loadRows(db, userId)).get(sourceId(preset.id))?.payload ?? state;
        }
      }
      if (state.enabled && state.cursorDay < yesterday) delayed = true;
    }
    return { id: preset.id, state };
  }));

  return { portfolios, delayed };
}
