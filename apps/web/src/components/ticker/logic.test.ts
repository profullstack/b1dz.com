import { describe, expect, it } from 'vitest';
import { ago, canOrder, chartFrom, isTickerColumn, newsFrom, placeCard, resolveTicker, splitTickers, terminalHref, tickerCards } from './logic';

describe('resolveTicker', () => {
  it('reads stock and ETF tickers', () => {
    expect(resolveTicker(' nvda ')).toEqual({ symbol: 'NVDA', kind: 'equity' });
    expect(resolveTicker('BRK.B')).toEqual({ symbol: 'BRK.B', kind: 'equity' });
  });
  it('reads crypto pairs in either spelling', () => {
    expect(resolveTicker('BTC-USD')).toEqual({ symbol: 'BTC-USD', kind: 'crypto' });
    expect(resolveTicker('eth/usdt')).toEqual({ symbol: 'ETH-USDT', kind: 'crypto' });
  });
  it('treats a bare coin as the coin only on a crypto surface', () => {
    expect(resolveTicker('BTC')).toEqual({ symbol: 'BTC', kind: 'equity' });
    expect(resolveTicker('BTC', { crypto: true })).toEqual({ symbol: 'BTC-USD', kind: 'crypto' });
    expect(resolveTicker('BTC-USDT-SWAP', { crypto: true })).toBeNull();
  });
  it('rejects what is not a ticker', () => {
    for (const v of ['', '2026', 'hello world', 'a'.repeat(30), null, 42, undefined]) expect(resolveTicker(v)).toBeNull();
  });
});

describe('cards and links', () => {
  it('names ticker columns', () => {
    expect(isTickerColumn('symbol')).toBe(true);
    expect(isTickerColumn('Ticker')).toBe(true);
    expect(isTickerColumn('name')).toBe(false);
  });
  it('only sends US stocks and ETFs to a broker', () => {
    expect(canOrder({ symbol: 'NVDA', kind: 'equity' })).toBe(true);
    expect(canOrder({ symbol: 'BTC-USD', kind: 'crypto' })).toBe(false);
    expect(canOrder({ symbol: '^GSPC', kind: 'equity' })).toBe(false);
  });
  it('picks the one-year chart and the right news card', () => {
    expect(tickerCards({ symbol: 'NVDA', kind: 'equity' })).toEqual({
      chart: { id: 'equities.price-history', params: { symbol: 'NVDA', range: '1Y' } },
      news: { id: 'equities.news', params: { symbol: 'NVDA' } },
    });
    expect(tickerCards({ symbol: 'SOL-USD', kind: 'crypto' }).news.id).toBe('crypto.news-search');
  });
  it('links to the company or the coin dashboard', () => {
    expect(terminalHref({ symbol: 'NVDA', kind: 'equity' })).toBe('/terminal?d=company&t=overview&symbol=NVDA');
    expect(terminalHref({ symbol: 'BTC-USD', kind: 'crypto' })).toBe('/terminal?d=crypto&t=spot&symbol=BTC-USD');
  });
});

describe('chartFrom', () => {
  const blocks = [
    { kind: 'chart', series: [{ name: 'X', points: [[3, 12], [1, 10], [2, Number.NaN]] as [number, number][] }] },
    { kind: 'stats', items: [{ label: 'Period high', value: 14 }, { label: 'Period low', value: 9 }] },
  ];
  it('sorts the points, drops bad ones and computes the return', () => {
    const c = chartFrom(blocks)!;
    expect(c.points).toEqual([[1, 10], [3, 12]]);
    expect(c.last).toBe(12);
    expect(c.change).toBeCloseTo(20);
    expect([c.high, c.low]).toEqual([14, 9]);
  });
  it('falls back to the series for the range and gives null without a chart', () => {
    const c = chartFrom([blocks[0]])!;
    expect([c.high, c.low]).toEqual([12, 10]);
    expect(chartFrom([{ kind: 'stats', items: [] }])).toBeNull();
    expect(chartFrom(undefined)).toBeNull();
  });
});

describe('newsFrom', () => {
  it('reads both news card shapes and keeps only web links', () => {
    const out = newsFrom([
      {
        kind: 'table',
        rows: [
          { date: 1_700_000_000_000, title: ' A ', publisher: 'Pub', url: 'https://a.example/x' },
          { time: '2026-12-01T10:00:00Z', title: 'B', source: 'Src +2', link: 'javascript:alert(1)' },
          { title: '' },
        ],
      },
    ]);
    expect(out).toEqual([
      { t: 1_700_000_000_000, title: 'A', publisher: 'Pub', url: 'https://a.example/x' },
      { t: Date.parse('2026-12-01T10:00:00Z'), title: 'B', publisher: 'Src +2', url: null },
    ]);
  });
  it('stops at the limit', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ title: `h${i}` }));
    expect(newsFrom([{ kind: 'table', rows }], 3)).toHaveLength(3);
  });
});

describe('ago', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  it('prints a short age', () => {
    expect(ago(now - 5 * 60_000, now)).toBe('5m');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3h');
    expect(ago(now - 4 * 86_400_000, now)).toBe('4d');
    expect(ago(now - 21 * 86_400_000, now)).toBe('3w');
    expect(ago(null, now)).toBe('');
  });
});

describe('placeCard', () => {
  const vp = { width: 1000, height: 800 };
  const card = { width: 360, height: 300 };
  it('sits below the chip when there is room', () => {
    expect(placeCard({ left: 100, top: 100, width: 40, height: 16 }, card, vp)).toEqual({ left: 100, top: 122, side: 'below' });
  });
  it('flips above near the bottom edge', () => {
    expect(placeCard({ left: 100, top: 700, width: 40, height: 16 }, card, vp)).toEqual({ left: 100, top: 394, side: 'above' });
  });
  it('stays inside the viewport on the right and on a small screen', () => {
    expect(placeCard({ left: 950, top: 100, width: 40, height: 16 }, card, vp).left).toBe(632);
    const small = placeCard({ left: 10, top: 300, width: 40, height: 16 }, { width: 344, height: 500 }, { width: 360, height: 560 });
    expect(small.left).toBe(8);
    expect(small.top).toBeGreaterThanOrEqual(8);
    expect(small.top + 500).toBeLessThanOrEqual(560 - 8);
  });
});

describe('splitTickers', () => {
  it('chips cashtags and known symbols, and leaves other capitals alone', () => {
    const segs = splitTickers('The CEO of NVDA said $amd and $BTC-USD beat GDP.', ['NVDA']);
    expect(segs.filter((s) => s.ticker).map((s) => [s.text, s.ticker!.symbol])).toEqual([
      ['NVDA', 'NVDA'],
      ['$amd', 'AMD'],
      ['$BTC-USD', 'BTC-USD'],
    ]);
    expect(segs.map((s) => s.text).join('')).toBe('The CEO of NVDA said $amd and $BTC-USD beat GDP.');
  });
  it('leaves prices and plain text untouched', () => {
    expect(splitTickers('It cost $5 and $1,200.')).toEqual([{ text: 'It cost $5 and $1,200.' }]);
    expect(splitTickers('')).toEqual([]);
  });
});
