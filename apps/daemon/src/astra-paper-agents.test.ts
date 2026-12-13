import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { PAPER_DAY_MS, openPaperPortfolio, utcDay, type PaperBar } from '@b1dz/core/astra-paper';

const mocks = vi.hoisted(() => ({ rows: vi.fn(), entitled: vi.fn(), save: vi.fn() }));
vi.mock('@b1dz/source-crypto-trade', () => ({ fetchHistoricalCandles: vi.fn() }));
vi.mock('@b1dz/storage-supabase/astra-paper', () => ({
  activePaperPortfolioPages: mocks.rows,
  paperEntitledUsers: mocks.entitled,
  commitPaperCheck: mocks.save,
  PaperConflict: class extends Error {},
}));

import { checkAstraPaperAgents } from './astra-paper-agents.js';
import { PaperConflict } from '@b1dz/storage-supabase/astra-paper';

const db = {} as SupabaseClient;
const now = Date.parse('2026-12-13T13:00:00Z');
const bars: PaperBar[] = Array.from({ length: 100 }, (_, i) => ({
  day: utcDay(now) - (100 - i) * PAPER_DAY_MS,
  prices: { 'BTC-USD': 100 + i, 'ETH-USD': 300 - i },
}));
const row = (user_id: string, started = now) => ({ user_id, source_id: 'astra-paper:crypto-trend', updated_at: new Date(started).toISOString(), payload: openPaperPortfolio(started) });

describe('background paper agents', () => {
  it('checks existing portfolios, settles a completed fill and pauses expired access', async () => {
    mocks.save.mockReset();
    const active = row('active', now - PAPER_DAY_MS);
    const expired = row('expired');
    mocks.rows.mockImplementation(async function* () { yield [active, expired]; });
    mocks.entitled.mockResolvedValue(new Set(['active']));
    const prices = vi.fn(async () => bars);

    await expect(checkAstraPaperAgents(db, prices, now)).resolves.toBe(1);
    expect(prices).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith(db, active, expect.objectContaining({
      enabled: true, fillCount: 1, agent: expect.objectContaining({ checkedAt: now, targets: { 'BTC-USD': 0.5, 'ETH-USD': 0 } }),
    }), expect.arrayContaining([expect.objectContaining({ title: '50-day Crypto Trend recorded 1 paper fill' })]));
    expect(mocks.save).toHaveBeenCalledWith(db, expired, expect.objectContaining({ enabled: false, fillCount: 0 }), expect.arrayContaining([expect.objectContaining({ title: '50-day Crypto Trend paused' })]));
  });

  it('does not overwrite a portfolio that pauses during a check', async () => {
    const active = row('active');
    mocks.rows.mockImplementation(async function* () { yield [active]; });
    mocks.entitled.mockResolvedValue(new Set(['active']));
    mocks.save.mockReset().mockRejectedValueOnce(new PaperConflict());

    await expect(checkAstraPaperAgents(db, async () => bars, now)).resolves.toBe(0);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
});
