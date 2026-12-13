import type { SupabaseClient } from '@supabase/supabase-js';
import { ASTRA_TRADING_PLUGIN_ID } from '@b1dz/core/catalog';
import {
  ASTRA_PAPER_PRESETS, openPaperPortfolio, paperSourceId, resumePaperPortfolio,
  type PaperPortfolio, type PaperPreset, type PaperPresetId,
} from '@b1dz/core/astra-paper';

const sources = ASTRA_PAPER_PRESETS.map(({ id }) => paperSourceId(id));
const columns = 'user_id, source_id, payload, updated_at';
const PAGE_SIZE = 250;

export interface PaperRow { user_id: string; source_id: string; updated_at: string; payload: PaperPortfolio }

export class PaperConflict extends Error {}

async function loadRows(db: SupabaseClient, userId: string): Promise<Map<string, PaperRow>> {
  const { data, error } = await db.from('source_state').select(columns)
    .eq('user_id', userId).in('source_id', sources).returns<PaperRow[]>();
  if (error) throw new Error(`Read paper portfolios: ${error.message}`);
  return new Map((data ?? []).map((row) => [row.source_id, row]));
}

export async function updatePaperPortfolio(
  db: SupabaseClient, userId: string, preset: PaperPreset, action: 'enable' | 'pause', now = Date.now(),
): Promise<PaperPortfolio | null> {
  const row = (await loadRows(db, userId)).get(paperSourceId(preset.id));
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

export async function savePaperPortfolio(db: SupabaseClient, userId: string, id: PaperPresetId, payload: PaperPortfolio, old?: PaperRow) {
  const previous = old ? Date.parse(old.updated_at) : 0;
  const updatedAt = new Date(Math.max(Date.now(), previous + 1)).toISOString();
  const values = { payload, updated_at: updatedAt };
  const query = old
    ? db.from('source_state').update(values).eq('user_id', userId).eq('source_id', paperSourceId(id)).eq('updated_at', old.updated_at)
    : db.from('source_state').upsert({ ...values, user_id: userId, source_id: paperSourceId(id) }, { onConflict: 'user_id,source_id', ignoreDuplicates: true });
  const { data, error } = await query.select('source_id').maybeSingle();
  if (error) throw new Error(`Save paper portfolio: ${error.message}`);
  if (!data) throw new PaperConflict('The paper portfolio changed. Refresh and try again.');
}

export async function commitPaperCheck(
  db: SupabaseClient, row: PaperRow, payload: PaperPortfolio, alerts: { key: string; title: string; body: string }[],
) {
  const { data, error } = await db.rpc('commit_astra_paper_check', {
    account_id: row.user_id,
    agent_source: row.source_id,
    expected_at: row.updated_at,
    portfolio: payload,
    alerts,
  });
  if (error) throw new Error(`Save paper check: ${error.message}`);
  if (!data) throw new PaperConflict('The paper portfolio changed. Refresh and try again.');
}

export async function paperPortfolios(db: SupabaseClient, userId: string) {
  const rows = await loadRows(db, userId);
  const portfolios = ASTRA_PAPER_PRESETS.map(({ id }) => ({ id, state: rows.get(paperSourceId(id))?.payload ?? null }));
  return { portfolios, delayed: portfolios.some(({ state }) => state?.enabled && state.agent?.status === 'waiting-for-data') };
}

/** Service-role workers page through enabled portfolios across accounts. */
export async function* activePaperPortfolioPages(db: SupabaseClient) {
  let after: PaperRow | undefined;
  for (;;) {
    let query = db.from('source_state').select(columns)
      .in('source_id', sources).eq('payload->>enabled', 'true')
      .order('user_id').order('source_id').limit(PAGE_SIZE);
    if (after) {
      query = query.or(`user_id.gt.${after.user_id},and(user_id.eq.${after.user_id},source_id.gt.${after.source_id})`);
    }
    const { data, error } = await query.returns<PaperRow[]>();
    if (error) throw new Error(`Read active paper portfolios: ${error.message}`);
    if (!data?.length) return;
    yield data;
    if (data.length < PAGE_SIZE) return;
    after = data.at(-1);
  }
}

export async function paperEntitledUsers(db: SupabaseClient, userIds: string[], now: number): Promise<Set<string>> {
  const paid = await db.from('user_installed_plugins').select('user_id')
    .in('user_id', userIds).eq('plugin_id', ASTRA_TRADING_PLUGIN_ID)
    .eq('status', 'active').gt('paid_until', new Date(now).toISOString());
  if (paid.error) throw new Error(`Read paper agent access: ${paid.error.message}`);
  const entitled = new Set((paid.data ?? []).map(({ user_id }) => user_id as string));
  const remaining = userIds.filter((userId) => !entitled.has(userId));
  if (remaining.length) {
    const waiver = await db.rpc('astra_newsletter_access', { account_ids: remaining });
    if (waiver.error) throw new Error(`Read waived agent access: ${waiver.error.message}`);
    for (const row of (waiver.data ?? []) as { user_id: string }[]) entitled.add(row.user_id);
  }
  return entitled;
}
