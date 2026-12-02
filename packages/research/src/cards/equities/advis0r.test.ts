import { describe, expect, it } from 'vitest';
import { Http } from '../../http.js';
import { createContext } from '../../registry.js';
import { registry } from '../index.js';
import { advis0rCryptoCards } from '../crypto/advis0r.js';
import { advis0rCards } from './advis0r.js';

const NOW = new Date('2026-12-03T13:04:45.700Z');

const WCC = {
  ticker: 'WCC',
  companyName: 'WESCO International, Inc.',
  lastPrice: 328,
  delayed: true,
  technicalScore: { score: 41.23 },
  overallScore: 57.24,
  confidence: 80,
  classification: 'conservative',
  aiAnalysis: { provider: 'c0mpute', model: 'qwen', analysis: { thesis: 'Guidance reset.', catalystSummary: ['Data centers +40%'], riskSummary: ['Debt'] } },
  sources: [
    { url: 'https://example.com/a', title: 'Older', publisher: 'A', publishedAt: '2026-11-01' },
    { url: 'https://example.com/b', title: 'Newer', publisher: 'B', publishedAt: '2026-12-01' },
  ],
  disclaimer: 'Research aid,\nnot advice.',
  reportGeneratedAt: '2026-12-02T13:04:45.700Z',
};

const BTC = {
  symbol: 'BTC/USD',
  name: 'Bitcoin',
  snapshot: { latestTrade: { price: 59779.7 }, change: { percent: 0.25 } },
  technical: { rsi14: 29.4, trend: 'down', sma: { '20': 61612, '50': 71930 } },
  technicalScore: { score: 21, breakdown: { movingAverages: 0, breakout: 6 } },
  caveats: ['One venue only.'],
  generatedAt: '2026-12-02T13:08:05.934Z',
  disclaimer: 'Not advice.',
};

function ctxFor(handler: (url: string) => { status?: number; body: unknown }) {
  const urls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const { status = 200, body } = handler(url);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { ctx: createContext({ http: new Http({ fetch: impl, hostGapMs: 0 }), env: {}, now: () => NOW }), urls };
}

describe('equities.advis0r card', () => {
  const card = advis0rCards[0];

  it('is on the Company dashboard and keyless', () => {
    const r = registry();
    expect(r.card('equities.advis0r')).toBeDefined();
    const company = r.dashboards.find((d) => d.id === 'company')!;
    expect(company.tabs.some((t) => t.cards.includes('equities.advis0r'))).toBe(true);
    expect(card.needsKey).toBeUndefined();
  });

  it('renders score, thesis, catalysts, risks, newest sources and the advis0r link', async () => {
    const { ctx, urls } = ctxFor(() => ({ body: WCC }));
    const res = await card.run(ctx, { symbol: 'wcc' });
    expect(urls).toEqual(['https://advis0r.pwa.pit.world/api/ticker?symbol=WCC']);
    const stats = res.blocks[0];
    expect(stats.kind).toBe('stats');
    if (stats.kind !== 'stats') return;
    const byLabel = Object.fromEntries(stats.items.map((i) => [i.label, i.value]));
    expect(byLabel).toMatchObject({ 'advis0r score': 57.24, Confidence: 80, 'Technical score': 41.23, Classification: 'conservative', 'Report age': '1.0 days' });
    const texts = res.blocks.filter((b) => b.kind === 'text').map((b) => (b.kind === 'text' ? `${b.title}: ${b.text}` : ''));
    expect(texts).toEqual([
      'Thesis (c0mpute · qwen): Guidance reset.',
      'Catalysts: • Data centers +40%',
      'Risks: • Debt',
      'Full report: https://advis0r.pwa.pit.world/stocks/WCC',
    ]);
    const table = res.blocks.find((b) => b.kind === 'table');
    expect(table?.kind === 'table' && table.rows.map((r) => r.title)).toEqual(['Newer', 'Older']);
    expect(res.sourceUrl).toBe('https://advis0r.pwa.pit.world/stocks/WCC');
    expect(res.asOf).toBe(WCC.reportGeneratedAt);
    expect(res.notes).toContain('Research aid, not advice.');
  });

  it('turns an unknown ticker into a readable source error', async () => {
    const { ctx } = ctxFor(() => ({ status: 400, body: { error: '"ZZZZ" is not a ticker' } }));
    await expect(card.run(ctx, { symbol: 'ZZZZ' })).rejects.toMatchObject({ name: 'SourceError', source: 'advis0r.com', message: 'advis0r.com: no report for ZZZZ' });
  });
});

describe('crypto.advis0r card', () => {
  const card = advis0rCryptoCards[0];

  it('is on the Crypto: Coin technicals tab', () => {
    const coin = registry().dashboards.find((d) => d.id === 'crypto')!;
    expect(coin.tabs.find((t) => t.id === 'technicals')?.cards).toContain('crypto.advis0r');
  });

  it('renders the technical score and breakdown for a pair', async () => {
    const { ctx, urls } = ctxFor(() => ({ body: BTC }));
    const res = await card.run(ctx, { symbol: 'BTC-USD' });
    expect(urls).toEqual(['https://advis0r.pwa.pit.world/api/crypto/report?symbol=BTC%2FUSD']);
    const stats = res.blocks[0];
    if (stats.kind !== 'stats') throw new Error('expected stats');
    expect(Object.fromEntries(stats.items.map((i) => [i.label, i.value]))).toMatchObject({ 'Technical score': 21, 'Last price': 59779.7, 'RSI 14': 29.4, Trend: 'down', 'SMA 20': 61612 });
    const table = res.blocks.find((b) => b.kind === 'table');
    expect(table?.kind === 'table' && table.rows).toEqual([{ part: 'Moving averages', points: 0 }, { part: 'Breakout', points: 6 }]);
    expect(res.sourceUrl).toBe('https://advis0r.pwa.pit.world/crypto/BTC-USD');
    expect(res.notes).toEqual(['One venue only.', 'Not advice.']);
  });
});
