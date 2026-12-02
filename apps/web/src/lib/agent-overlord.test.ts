import { describe, expect, it, vi } from 'vitest';

vi.mock('@b1dz/core', () => ({ getRuntimeSourceState: async () => null }));

import { alertsView, dayStart, pnlSummary, recentTrades, venueBalances, workerStatus, type Sources } from './agent-overlord';

const NOW = Date.parse('2026-12-02T18:00:00Z');
const H = 3_600_000;
const trade = (exitTime: number, netPnl: number, fee = 0.1) => ({
  exchange: 'kraken', pair: 'BTC-USD', strategyId: 'momentum', entryPrice: 100, exitPrice: 101, volume: 1, entryTime: exitTime - H, exitTime, grossPnl: netPnl + fee, fee, netPnl,
});

describe('dayStart', () => {
  it('is UTC midnight by default and local midnight with an offset', () => {
    expect(new Date(dayStart(NOW)).toISOString()).toBe('2026-12-02T00:00:00.000Z');
    // PST (offset 480): 18:00Z is 10:00 local, so the day began at 08:00Z.
    expect(new Date(dayStart(NOW, 480)).toISOString()).toBe('2026-12-02T08:00:00.000Z');
    // 03:00Z on the 3rd is still the 2nd in PST.
    expect(new Date(dayStart(Date.parse('2026-12-03T03:00:00Z'), 480)).toISOString()).toBe('2026-12-02T08:00:00.000Z');
  });
});

describe('pnlSummary', () => {
  const payload = {
    tradeStatus: {
      positions: [
        { exchange: 'gemini', pair: 'SOL-USD', entryPrice: 200, currentPrice: 210, volume: 0.5, pnlUsd: 5 },
        { exchange: 'kraken', pair: 'ETH-USD', entryPrice: 3000, currentPrice: 2970, volume: 0.01, pnlUsd: -0.3 },
      ],
      dailyPnl: 2.5,
      dailyLossLimitHit: false,
    },
    tradeState: {
      closedTrades: [
        trade(NOW - 2 * H, 3), // today
        trade(NOW - 3 * H, -0.5), // today
        trade(NOW - 3 * 24 * H, 4), // 7d
        trade(NOW - 20 * 24 * H, -2), // 30d
        trade(NOW - 90 * 24 * H, 10), // all only
      ],
    },
  };

  it('splits realized P&L by period with wins and losses', () => {
    const s = pnlSummary(payload, NOW);
    expect(s.realized.today).toMatchObject({ netUsd: 2.5, trades: 2, wins: 1, losses: 1, feesUsd: 0.2 });
    expect(s.realized.d7).toMatchObject({ netUsd: 6.5, trades: 3 });
    expect(s.realized.d30).toMatchObject({ netUsd: 4.5, trades: 4 });
    expect(s.realized.all).toMatchObject({ netUsd: 14.5, trades: 5, wins: 3, losses: 2 });
    expect(s.engineToday).toMatchObject({ pnlUsd: 2.5, lossLimitHit: false });
  });

  it('sums unrealized P&L over open positions', () => {
    const s = pnlSummary(payload, NOW);
    expect(s.unrealized).toEqual({ usd: 4.7, pct: 3.62, openPositions: 2, notionalUsd: 130 });
  });

  it('prefers the engine lifetime total for "all"', () => {
    const s = pnlSummary({ ...payload, tradeStatus: { ...payload.tradeStatus, cumulativePnl: 99.123, cumulativeFees: 7 } }, NOW);
    expect(s.realized.all.netUsd).toBe(99.12);
    expect(s.realized.all.feesUsd).toBe(7);
  });

  it('builds a daily series ending today', () => {
    const s = pnlSummary(payload, NOW, 0, 7);
    expect(s.series).toHaveLength(7);
    expect(s.series[6]).toEqual({ day: '2026-12-02', netUsd: 2.5, trades: 2 });
    expect(s.series[3]).toEqual({ day: '2026-11-29', netUsd: 4, trades: 1 });
  });

  it('is all zeros with no data', () => {
    const s = pnlSummary(null, NOW);
    expect(s.realized.all).toEqual({ netUsd: 0, feesUsd: 0, trades: 0, wins: 0, losses: 0 });
    expect(s.unrealized.openPositions).toBe(0);
    expect(s.engineToday.pnlUsd).toBeNull();
  });
});

describe('workerStatus', () => {
  it('reports running, locked, stale, disabled and off', () => {
    const sources: Sources = {
      'crypto-trade': { payload: { enabled: true, daemon: { status: 'running', lastTickAt: new Date(NOW - 5_000).toISOString(), version: '0.12.0' }, tradeStatus: { exchangeStates: [{ exchange: 'kraken', readyPairs: 4, warmingPairs: 0, openPositions: 1, blockedReason: null }] } }, updatedAt: null },
      'crypto-arb': { payload: { enabled: true, daemon: { status: 'locked', lockReason: 'locked: unlock to resume', lastTickAt: new Date(NOW - 10_000).toISOString() } }, updatedAt: null },
      'crypto-dca': { payload: { enabled: true, daemon: { status: 'running', lastTickAt: new Date(NOW - 10 * 60_000).toISOString() } }, updatedAt: null },
      equities: { payload: { enabled: false, daemon: { status: 'disabled', lastTickAt: new Date(NOW).toISOString() } }, updatedAt: null },
    };
    const s = workerStatus(sources, NOW);
    const by = Object.fromEntries(s.workers.map((w) => [w.id, w]));
    expect(by['crypto-trade']).toMatchObject({ status: 'running', ageSec: 5, version: '0.12.0', lockReason: null });
    expect(by['crypto-arb']).toMatchObject({ status: 'locked', lockReason: 'locked: unlock to resume' });
    expect(by['crypto-dca'].status).toBe('stale');
    expect(by.equities).toMatchObject({ status: 'disabled', enabled: false });
    expect(by['pumpfun-trade']).toMatchObject({ status: 'off', enabled: false });
    expect(s.locked).toBe(true);
    expect(s.unlockUrl).toBe('https://b1dz.com/settings');
    expect(s.daemonOnline).toBe(true);
    expect(s.engine.exchanges).toEqual([{ exchange: 'kraken', readyPairs: 4, openPositions: 1, blockedReason: null }]);
  });
});

describe('venueBalances', () => {
  it('values holdings per venue and carries venue errors', () => {
    const arb = {
      prices: [{ exchange: 'kraken', pair: 'BTC-USD', bid: 100_000, ask: 100_010 }],
      krakenBalance: { ZUSD: '50.5', XXBT: '0.001', DUST: '0.5' },
      geminiBalance: { USD: '0.98', SOL: '0.2' },
      exchangeErrors: { coinbase: '401 Unauthorized' },
    };
    const trd = { tradeStatus: { positions: [{ pair: 'SOL-USD', entryPrice: 200, currentPrice: 210, volume: 0.2, pnlUsd: 2 }], dexBalances: [{ venue: 'jupiter', usdc: 12 }] } };
    const v = venueBalances(arb, trd, NOW);
    const by = Object.fromEntries(v.venues.map((x) => [x.venue, x]));
    expect(by.kraken.totalUsd).toBe(150.5);
    expect(by.kraken.holdings.map((h) => h.asset)).toEqual(['BTC', 'USD']);
    expect(by.gemini.totalUsd).toBe(42.98);
    expect(by.coinbase).toMatchObject({ connected: false, error: '401 Unauthorized', totalUsd: 0 });
    expect(by.jupiter.totalUsd).toBe(12);
    expect(v.totalUsd).toBe(205.48);
  });
});

describe('recentTrades and alertsView', () => {
  it('lists closed trades newest first with queued agent buys', () => {
    const sources: Sources = { 'crypto-trade': { payload: { tradeState: { closedTrades: [trade(NOW - 5 * H, 1), trade(NOW - H, -1)] } }, updatedAt: null } };
    const r = recentTrades(sources, [{ pair: 'BTC-USD', usd: 5, enqueuedAt: 'x' }], 10);
    expect(r.closed.map((t) => t.netUsd)).toEqual([-1, 1]);
    expect(r.pendingAgentOrders).toEqual([{ pair: 'BTC-USD', usd: 5, side: 'buy', exchange: null, enqueuedAt: 'x' }]);
    expect(r.stockOrders).toEqual([]);
  });

  it('flattens alert payloads to text and tails the activity log', () => {
    const a = alertsView([{ source_id: 'crypto-trade', level: 'bad', payload: { title: 'Kraken key invalid' }, at: '2026-12-02T00:00:00Z' }], { activityLog: [{ at: '1', text: 'a' }, { at: '2', text: 'b' }] }, 1);
    expect(a.alerts).toEqual([{ at: '2026-12-02T00:00:00Z', level: 'bad', source: 'crypto-trade', text: 'Kraken key invalid' }]);
    expect(a.activity).toEqual([{ at: '2', text: 'b' }]);
  });
});
