import { describe, expect, it, vi } from 'vitest';
import {
  advis0rPair,
  advis0rTicker,
  createAdvis0rClient,
  cryptoApiUrl,
  cryptoPageUrl,
  decodeEntities,
  parseCryptoReport,
  parseTickerReport,
  reportAgeDays,
  stockPageUrl,
  tickerApiUrl,
} from './index.js';

/** Trimmed from a live /api/ticker?symbol=WCC response (2026-12-02). */
const WCC = {
  ticker: 'WCC',
  companyName: 'WESCO International, Inc.',
  lastPrice: 328,
  priceTimestamp: '2026-12-01T20:59:53.540939249Z',
  delayed: true,
  technicalScore: { symbol: 'WCC', score: 41.23 },
  overallScore: 57.24,
  confidence: 80,
  classification: 'conservative',
  analysis: { thesis: 'Deterministic offline assessment.', catalystSummary: ['offline catalyst'], riskSummary: [] },
  aiAnalysis: {
    provider: 'c0mpute',
    model: 'qwen',
    analysis: {
      thesis: 'WESCO reset its 2026 guidance.',
      catalystSummary: ['Data center growth of more than 40%.', 'Wesco&#x27;s margin expansion'],
      riskSummary: ['Debt load'],
    },
  },
  sources: [
    { url: 'https://example.com/old', title: 'Old', publisher: 'A', publishedAt: '2026-10-01' },
    { url: 'javascript:alert(1)', title: 'Bad', publisher: 'X', publishedAt: '2026-12-01' },
    { url: 'https://example.com/new', title: 'New', publisher: 'B', publishedAt: '2026-12-01' },
  ],
  disclaimer: 'Research aid, not advice.',
  reportGeneratedAt: '2026-12-02T13:04:45.700Z',
};

const BTC = {
  symbol: 'BTC/USD',
  name: 'Bitcoin',
  snapshot: { latestTrade: { price: 59779.7 }, change: { percent: 0.25 } },
  technical: { lastClose: 59767, rsi14: 29.4, trend: 'down', sma: { '20': 61612, '50': 71930, '200': 71312 } },
  technicalScore: { score: 21, breakdown: { movingAverages: 0, breakout: 6, trend: 5 } },
  caveats: ['Volume is one venue only.'],
  generatedAt: '2026-12-02T13:08:05.934Z',
  disclaimer: 'Not advice.',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('parseTickerReport', () => {
  it('normalises a live-shaped report, preferring the AI analysis', () => {
    const r = parseTickerReport(WCC)!;
    expect(r).toMatchObject({ symbol: 'WCC', overallScore: 57.24, confidence: 80, technicalScore: 41.23, classification: 'conservative', delayed: true });
    expect(r.analysis).toEqual({
      provider: 'c0mpute',
      model: 'qwen',
      thesis: 'WESCO reset its 2026 guidance.',
      catalysts: ['Data center growth of more than 40%.', "Wesco's margin expansion"],
      risks: ['Debt load'],
    });
  });

  it('sorts sources newest first and drops non-http links', () => {
    const r = parseTickerReport(WCC)!;
    expect(r.sources.map((s) => s.title)).toEqual(['New', 'Old']);
  });

  it('falls back to the deterministic analysis when there is no AI analysis', () => {
    const r = parseTickerReport({ ...WCC, aiAnalysis: undefined })!;
    expect(r.analysis).toMatchObject({ provider: 'advis0r', thesis: 'Deterministic offline assessment.', catalysts: ['offline catalyst'] });
  });

  it('rejects error bodies and reports without a score', () => {
    expect(parseTickerReport({ error: 'not a ticker' })).toBeNull();
    expect(parseTickerReport({ ...WCC, overallScore: null })).toBeNull();
    expect(parseTickerReport({ ...WCC, confidence: 'x' })).toBeNull();
    expect(parseTickerReport(null)).toBeNull();
    expect(parseTickerReport('html')).toBeNull();
  });

  it('clamps scores into 0..100', () => {
    expect(parseTickerReport({ ...WCC, overallScore: 140, confidence: -5 })).toMatchObject({ overallScore: 100, confidence: 0 });
  });
});

describe('parseCryptoReport', () => {
  it('normalises a live-shaped report', () => {
    expect(parseCryptoReport(BTC)).toMatchObject({
      symbol: 'BTC/USD',
      lastPrice: 59779.7,
      changePct: 0.25,
      technicalScore: 21,
      rsi14: 29.4,
      trend: 'down',
      breakdown: { movingAverages: 0, breakout: 6, trend: 5 },
      caveats: ['Volume is one venue only.'],
    });
  });
  it('rejects an error body', () => {
    expect(parseCryptoReport({ error: 'not a supported crypto pair' })).toBeNull();
  });
});

describe('helpers', () => {
  it('computes report age in days', () => {
    const now = Date.parse('2026-12-04T13:04:45.700Z');
    expect(reportAgeDays({ reportGeneratedAt: '2026-12-02T13:04:45.700Z' }, now)).toBeCloseTo(2);
    expect(reportAgeDays({ reportGeneratedAt: null }, now)).toBeNull();
    expect(reportAgeDays({ reportGeneratedAt: 'garbage' }, now)).toBeNull();
  });
  it('normalises tickers and pairs', () => {
    expect(advis0rTicker(' brk-b ')).toBe('BRK.B');
    expect(advis0rPair('btc')).toBe('BTC/USD');
    expect(advis0rPair('BTC-USD')).toBe('BTC/USD');
    expect(advis0rPair('eth/usdt')).toBe('ETH/USDT');
    expect(advis0rPair('XBT')).toBe('BTC/USD');
    expect(advis0rPair('solusd')).toBe('SOL/USD');
    expect(tickerApiUrl('wcc')).toBe('https://advis0r.pwa.pit.world/api/ticker?symbol=WCC');
    expect(cryptoApiUrl('btc-usd')).toBe('https://advis0r.pwa.pit.world/api/crypto/report?symbol=BTC%2FUSD');
    expect(stockPageUrl('wcc')).toBe('https://advis0r.pwa.pit.world/stocks/WCC');
    expect(cryptoPageUrl('BTC/USD')).toBe('https://advis0r.pwa.pit.world/crypto/BTC-USD');
  });
  it('decodes the entities advis0r passes through', () => {
    expect(decodeEntities('Wesco&#x27;s &amp; &#39;x&#39;')).toBe("Wesco's & 'x'");
  });
});

describe('createAdvis0rClient failure modes (never throws)', () => {
  it('returns the parsed report and caches it for the TTL', async () => {
    let t = 0;
    const fetchImpl = vi.fn(async () => json(WCC));
    const c = createAdvis0rClient({ fetch: fetchImpl as unknown as typeof fetch, now: () => t, ttlMs: 1000 });
    expect((await c.ticker('WCC'))?.overallScore).toBe(57.24);
    t = 999;
    await c.ticker('wcc');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t = 1000;
    await c.ticker('WCC');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('de-duplicates concurrent requests', async () => {
    const fetchImpl = vi.fn(async () => json(WCC));
    const c = createAdvis0rClient({ fetch: fetchImpl as unknown as typeof fetch });
    await Promise.all([c.ticker('WCC'), c.ticker('WCC'), c.ticker('WCC')]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('null on HTTP 400/404 (unknown ticker)', async () => {
    const onError = vi.fn();
    const c = createAdvis0rClient({ fetch: (async () => json({ error: '"ZZZZ" is not a ticker' }, 400)) as unknown as typeof fetch, onError });
    expect(await c.ticker('ZZZZ')).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('HTTP 400'));
    const c404 = createAdvis0rClient({ fetch: (async () => json({ error: 'no' }, 404)) as unknown as typeof fetch });
    expect(await c404.ticker('ZZZZ')).toBeNull();
  });

  it('null on a 200 error body, bad JSON and a network error', async () => {
    const errBody = createAdvis0rClient({ fetch: (async () => json({ error: 'x' })) as unknown as typeof fetch });
    expect(await errBody.ticker('WCC')).toBeNull();
    const html = createAdvis0rClient({ fetch: (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch });
    expect(await html.ticker('WCC')).toBeNull();
    const down = createAdvis0rClient({ fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    expect(await down.ticker('WCC')).toBeNull();
    expect(await down.crypto('BTC')).toBeNull();
  });

  it('null on timeout', async () => {
    vi.useFakeTimers();
    try {
      const hang = ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch;
      const onError = vi.fn();
      const c = createAdvis0rClient({ fetch: hang, timeoutMs: 8000, onError });
      const p = c.ticker('WCC');
      await vi.advanceTimersByTimeAsync(8000);
      expect(await p).toBeNull();
      expect(onError).toHaveBeenCalledWith(expect.stringContaining('timeout after 8000 ms'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches a failure for a shorter time so a dead endpoint is not hit every tick', async () => {
    let t = 0;
    const fetchImpl = vi.fn(async () => { throw new Error('down'); });
    const c = createAdvis0rClient({ fetch: fetchImpl as unknown as typeof fetch, now: () => t, ttlMs: 30 * 60_000, failureTtlMs: 60_000 });
    await c.ticker('WCC');
    t = 59_000;
    await c.ticker('WCC');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t = 60_000;
    await c.ticker('WCC');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('null for an empty symbol without a request', async () => {
    const fetchImpl = vi.fn();
    const c = createAdvis0rClient({ fetch: fetchImpl as unknown as typeof fetch });
    expect(await c.ticker('  ')).toBeNull();
    expect(await c.crypto('')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fetches the crypto report', async () => {
    const urls: string[] = [];
    const c = createAdvis0rClient({ fetch: (async (u: string) => { urls.push(u); return json(BTC); }) as unknown as typeof fetch });
    expect((await c.crypto('btc-usd'))?.technicalScore).toBe(21);
    expect(urls).toEqual(['https://advis0r.pwa.pit.world/api/crypto/report?symbol=BTC%2FUSD']);
  });
});
