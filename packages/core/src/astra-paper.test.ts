import { describe, expect, it } from 'vitest';
import {
  ASTRA_PAPER_PRESETS, PAPER_BANKROLL, PAPER_DAY_MS, PAPER_FEE,
  advancePaperPortfolio, checkPaperAgent, completedPaperBars, openPaperPortfolio, paperEquity, resumePaperPortfolio,
  type PaperBar,
} from './astra-paper.js';

const base = Date.parse('2026-01-01T00:00:00Z');
const data = (length = 110): PaperBar[] => Array.from({ length }, (_, i) => ({
  day: base + i * PAPER_DAY_MS,
  prices: { 'BTC-USD': 100 + i, 'ETH-USD': 300 - i },
}));

describe('Astra paper simulation', () => {
  it('aligns both assets and excludes incomplete and invalid candles', () => {
    const bars = [100, -1, 130, 140].map((close, i) => ({ ts: base + i * PAPER_DAY_MS, close }));
    const eth = [bars[0]!, bars[1]!, bars[3]!];
    expect(completedPaperBars(bars, eth, base + 3 * PAPER_DAY_MS + 1234)).toEqual([
      { day: base, prices: { 'BTC-USD': 100, 'ETH-USD': 100 } },
    ]);
  });

  it('uses yesterday’s trend at the next close, charges fees, and never backfills pre-activation trades', () => {
    const preset = ASTRA_PAPER_PRESETS[0];
    const bars = data();
    const activation = bars[100]!.day + 3600_000;
    const portfolio = openPaperPortfolio(activation);
    const fill = bars[100]!;
    fill.prices = { 'BTC-USD': 20, 'ETH-USD': 1000 }; // signal is still from the day before
    const next = advancePaperPortfolio(preset, portfolio, bars.slice(0, 101));
    expect(next.fills).toEqual([{ day: fill.day, symbol: 'BTC-USD', side: 'buy', notional: 5_000, fee: 5_000 * PAPER_FEE, price: 20 }]);
    expect(next.units).toEqual({ 'BTC-USD': 250, 'ETH-USD': 0 });
    expect(paperEquity(next)).toBe(PAPER_BANKROLL - 5_000 * PAPER_FEE);
    expect(advancePaperPortfolio(preset, next, bars.slice(0, 101))).toBe(next);
  });

  it('holds cash on weaker assets and catches up idempotently after pausing', () => {
    const bars = data();
    const state = openPaperPortfolio(bars[100]!.day);
    for (const preset of ASTRA_PAPER_PRESETS) {
      const before = advancePaperPortfolio(preset, state, bars.slice(0, 103));
      expect(before.units['ETH-USD']).toBe(0);
      expect(before.units['BTC-USD']).toBeGreaterThan(0);
      expect(before.cash).toBeGreaterThan(0);
      const paused = { ...before, enabled: false };
      expect(advancePaperPortfolio(preset, paused, bars)).toBe(paused);
      const resumed = resumePaperPortfolio(paused, bars[107]!.day);
      const after = advancePaperPortfolio(preset, resumed, bars);
      expect(after.fills.slice(before.fills.length).every(({ day }) => day >= bars[107]!.day)).toBe(true);
      expect(after.cursorDay).toBe(bars.at(-1)!.day);
    }
  });

  it('stops at missing market data and resumes once the gap is present', () => {
    const preset = ASTRA_PAPER_PRESETS[0];
    const bars = data();
    const state = openPaperPortfolio(bars[100]!.day);
    const partial = advancePaperPortfolio(preset, state, bars.filter((_, i) => i !== 102));
    expect(partial.cursorDay).toBe(bars[101]!.day);
    expect(advancePaperPortfolio(preset, partial, bars)).toEqual(advancePaperPortfolio(preset, state, bars));
  });

  it('records a signal for the next close without taking an early fill', () => {
    const bars = data(101);
    const now = bars.at(-1)!.day + PAPER_DAY_MS + 60_000;
    const state = openPaperPortfolio(now);
    expect(checkPaperAgent(ASTRA_PAPER_PRESETS[0], state, bars, now)).toMatchObject({
      fillCount: 0, cash: PAPER_BANKROLL,
      agent: { status: 'watching', checkedAt: now, signalDay: bars.at(-1)!.day, targets: { 'BTC-USD': 0.5, 'ETH-USD': 0 } },
    });
    expect(checkPaperAgent(ASTRA_PAPER_PRESETS[0], state, bars.slice(0, -1), now).agent?.status).toBe('waiting-for-data');
  });
});
