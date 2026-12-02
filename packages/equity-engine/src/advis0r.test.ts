import { describe, expect, it } from 'vitest';
import type { MarketSession, Signal } from '@b1dz/core';
import { advis0rBuyOverlay, advis0rMultiplier, DEFAULT_ADVIS0R_OVERLAY } from './advis0r.js';
import { decideEquityOrder, DEFAULT_EQUITY_RISK, type DecisionInput } from './index.js';

const cfg = DEFAULT_ADVIS0R_OVERLAY;
const fresh = (score: number, confidence: number) => ({ score, confidence, ageDays: 1 });

describe('advis0rMultiplier', () => {
  it('is 0.5 + score x confidence, clamped to 0.5..1.5', () => {
    expect(advis0rMultiplier(0, 0)).toBe(0.5);
    expect(advis0rMultiplier(57.24, 80)).toBeCloseTo(0.5 + 0.5724 * 0.8);
    expect(advis0rMultiplier(100, 100)).toBe(1.5);
    expect(advis0rMultiplier(100, 50)).toBe(1);
    expect(advis0rMultiplier(250, 250)).toBe(1.5); // out-of-range inputs clamp
    expect(advis0rMultiplier(Number.NaN, 80)).toBe(0.5);
  });
});

describe('advis0rBuyOverlay', () => {
  it('defaults: on, min score 40, max age 14 days', () => {
    expect(cfg).toEqual({ enabled: true, minScore: 40, maxAgeDays: 14 });
  });

  it('skips a buy when a fresh report scores below the minimum', () => {
    const o = advis0rBuyOverlay(fresh(39.9, 90), cfg);
    expect(o).toEqual({ action: 'skip', multiplier: 0, reason: 'advis0r score 39.9 < min 40' });
  });

  it('sizes a buy at the minimum score and above', () => {
    expect(advis0rBuyOverlay(fresh(40, 100), cfg)).toMatchObject({ action: 'size', multiplier: 0.9, neutral: false });
    expect(advis0rBuyOverlay(fresh(90, 100), cfg)).toMatchObject({ action: 'size', multiplier: 1.4 });
  });

  it('is neutral (1x, never a block) with no report', () => {
    expect(advis0rBuyOverlay(null, cfg)).toMatchObject({ action: 'size', multiplier: 1, neutral: true });
  });

  it('is neutral for a stale or undated report, even with a low score', () => {
    expect(advis0rBuyOverlay({ score: 5, confidence: 90, ageDays: 14.1 }, cfg)).toMatchObject({ action: 'size', multiplier: 1, neutral: true, reason: expect.stringContaining('stale') });
    expect(advis0rBuyOverlay({ score: 5, confidence: 90, ageDays: null }, cfg)).toMatchObject({ action: 'size', multiplier: 1, neutral: true });
    // exactly at the limit still counts
    expect(advis0rBuyOverlay({ score: 5, confidence: 90, ageDays: 14 }, cfg).action).toBe('skip');
  });

  it('is neutral when the overlay is off', () => {
    expect(advis0rBuyOverlay(fresh(1, 100), { ...cfg, enabled: false })).toMatchObject({ action: 'size', multiplier: 1, neutral: true });
  });

  it('honours a custom min score and max age', () => {
    expect(advis0rBuyOverlay(fresh(55, 50), { ...cfg, minScore: 60 }).action).toBe('skip');
    expect(advis0rBuyOverlay({ score: 10, confidence: 50, ageDays: 3 }, { ...cfg, maxAgeDays: 2 })).toMatchObject({ multiplier: 1, neutral: true });
  });
});

describe('overlay x engine caps (no existing control is loosened)', () => {
  const OPEN: MarketSession = { status: 'open', timezone: 'America/New_York' };
  const buy: Signal = { side: 'buy', strength: 0.8, reason: 'trend up' };
  const base = (perTradeUsd: number, over: Partial<DecisionInput> = {}): DecisionInput => ({
    signal: buy,
    symbol: 'WCC',
    session: OPEN,
    haltState: 'none',
    lastPrice: 100,
    account: { buyingPowerUsd: 10_000, equityUsd: 100_000 },
    position: { qty: 0 },
    config: { ...DEFAULT_EQUITY_RISK, perTradeUsd },
    supportsFractional: true,
    ...over,
  });
  const notional = (input: DecisionInput) => {
    const d = decideEquityOrder(input);
    return d.action === 'place' ? d.order.notionalUsd : null;
  };

  it('scales per-trade USD', () => {
    const m = advis0rMultiplier(90, 100); // 1.4
    expect(notional(base(500 * m))).toBe(700);
  });

  it('max position still caps an up-sized buy', () => {
    const m = advis0rMultiplier(100, 100); // 1.5
    expect(notional(base(1_800 * m, { position: { qty: 5 } }))).toBe(1_500); // 2000 cap - 500 held
  });

  it('buying power still caps an up-sized buy', () => {
    const m = advis0rMultiplier(100, 100);
    expect(notional(base(500 * m, { account: { buyingPowerUsd: 600, equityUsd: 100_000 } }))).toBe(600);
  });
});
