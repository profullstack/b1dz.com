import { describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@b1dz/research';
import { C0MPUTE_CARD_CHARS, REPORT_PROMPT, REPORT_QUESTION, SYSTEM_PROMPT, answerAnalyst, findSecurity, pickCards, prepareAnalyst, TECHNICAL_QUESTION, withAdvis0r, type C0mputeAsk, type FetchLike } from './analyst';

const hit = (dashboard: string, symbol: string): SearchHit => ({ kind: 'security', label: symbol, dashboard, params: { symbol } });

describe('analyst card picking', () => {
  it('sends chart questions about a stock to the technicals cards', async () => {
    const cards = await pickCards('where is NVDA support?', { search: async () => [hit('company', 'NVDA')] });
    expect(cards.map((c) => c.id)).toEqual(['technicals.summary', 'technicals.trendlines', 'technicals.patterns']);
    expect(cards[0].params).toEqual({ symbol: 'NVDA' });
  });

  it('uses the coin cards for a coin', async () => {
    const cards = await pickCards('is BTC breaking out of the triangle?', { search: async () => [hit('crypto', 'BTC-USD')] });
    expect(cards.map((c) => c.id)).toEqual(['crypto.technical-summary', 'crypto.trendlines', 'crypto.patterns']);
  });

  it('keeps the ticker overview for other questions', async () => {
    const cards = await pickCards('how did NVDA earnings look?', { search: async () => [hit('company', 'NVDA')] });
    expect(cards[0].id).not.toMatch(/^technicals\./);
  });

  it('recognises technical wording', () => {
    for (const q of ['RSI on AAPL', 'head and shoulders on SPY', 'fib levels for ETH', 'is it oversold']) expect(TECHNICAL_QUESTION.test(q), q).toBe(true);
    expect(TECHNICAL_QUESTION.test('what is the dividend yield')).toBe(false);
  });
});

describe('c0mpute first, Claude as the fallback', () => {
  const deps = { search: async () => [], runCard: async (id: string) => ({ id, title: id, source: 'FRED', text: 'x'.repeat(9000) }) };
  const prep = () => prepareAnalyst({ question: 'is the curve inverted?', cards: [{ id: 'rates.curve' }] }, deps);
  const claude = (text = 'Claude says yes.') =>
    vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 2000, output_tokens: 500 } }) })) as unknown as FetchLike & ReturnType<typeof vi.fn>;
  const dead = vi.fn(async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"invalid x-api-key"}}' })) as unknown as FetchLike;
  const c0 = (text: string): C0mputeAsk & ReturnType<typeof vi.fn> => vi.fn(async () => ({ text, model: 'qwen3.8:9b', inputTokens: 900, outputTokens: 120 })) as never;

  it('builds a compact copy of the prompt for the smaller models', async () => {
    const p = await prep();
    expect(p.user.length).toBeGreaterThan(9000);
    expect(p.userCompact.length).toBeLessThan(C0MPUTE_CARD_CHARS + 400);
    expect(p.userCompact).toContain('Question: is the curve inverted?');
    expect(p.userCompact).toContain('Source: FRED');
  });

  it('answers on c0mpute at no cost and never calls Claude', async () => {
    const fetchImpl = claude();
    const ask = c0('Inverted since March.');
    const a = await answerAnalyst(await prep(), { c0mpute: ask, apiKey: 'sk-ant', model: 'claude-opus-5-5', fetchImpl });
    expect(a).toEqual({ answer: 'Inverted since March.', model: 'c0mpute:qwen3.8:9b', usage: { input_tokens: 900, output_tokens: 120 }, costUsd: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(ask.mock.calls[0][0].user.length).toBeLessThan(C0MPUTE_CARD_CHARS + 400);
  });

  it('falls back to Claude with the full prompt when c0mpute fails or says nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const p = await prep();
    for (const ask of [vi.fn(async () => { throw new Error('no free node'); }), c0('   ')]) {
      const fetchImpl = claude();
      const a = await answerAnalyst(p, { c0mpute: ask as never, apiKey: 'sk-ant', model: 'claude-opus-5-5', fetchImpl });
      expect(a.answer).toBe('Claude says yes.');
      expect(a.costUsd).toBeGreaterThan(0);
      expect(JSON.parse((fetchImpl as never as { mock: { calls: [string, { body: string }][] } }).mock.calls[0][1].body).messages[0].content).toBe(p.user);
    }
  });

  it('still answers when the Claude key is dead, which used to take the analyst down', async () => {
    const a = await answerAnalyst(await prep(), { c0mpute: c0('Inverted.'), apiKey: 'sk-dead', model: 'claude-opus-5-5', fetchImpl: dead });
    expect(a.answer).toBe('Inverted.');
  });

  it('with no c0mpute key it is Claude alone, as before', async () => {
    const a = await answerAnalyst(await prep(), { c0mpute: null, apiKey: 'sk-ant', model: 'claude-opus-5-5', fetchImpl: claude() });
    expect(a.model).toBe('claude-opus-5-5');
  });

  it('names both failures when neither provider answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ask = vi.fn(async () => { throw new Error('no free node'); });
    await expect(answerAnalyst(await prep(), { c0mpute: ask as never, apiKey: 'sk-dead', model: 'claude-opus-5-5', fetchImpl: dead })).rejects.toThrow(/c0mpute: no free node; claude: anthropic http 401/);
    await expect(answerAnalyst(await prep(), { c0mpute: ask as never, apiKey: '', model: 'claude-opus-5-5', fetchImpl: dead })).rejects.toThrow(/no free node/);
  });
});

describe('advis0r research rides along for a security', () => {
  it('adds the equity card for a stock and the crypto card for a coin', () => {
    expect(withAdvis0r([{ id: 'equities.snapshot', params: { symbol: 'NVDA' } }]).at(-1)).toEqual({ id: 'equities.advis0r', params: { symbol: 'NVDA' } });
    expect(withAdvis0r([{ id: 'crypto.technical-summary', params: { symbol: 'BTC-USD' } }]).at(-1)).toEqual({ id: 'crypto.advis0r', params: { symbol: 'BTC-USD' } });
  });

  it('goes on top of four chosen cards instead of replacing one', () => {
    const four = ['equities.snapshot', 'technicals.summary', 'technicals.trendlines', 'technicals.patterns'].map((id) => ({ id, params: { symbol: 'NVDA' } }));
    const out = withAdvis0r(four);
    expect(out.map((c) => c.id)).toEqual([...four.map((c) => c.id), 'equities.advis0r']);
  });

  it('is not added twice, and not at all for cards about no security', () => {
    const has = [{ id: 'equities.advis0r', params: { symbol: 'NVDA' } }];
    expect(withAdvis0r(has)).toBe(has);
    const macro = [{ id: 'rates.curve' }, { id: 'overview.us-indices' }];
    expect(withAdvis0r(macro)).toBe(macro);
  });

  it('reaches the prompt, so the answer can cite it', async () => {
    const ran: string[] = [];
    const deps = { search: async () => [], runCard: async (id: string, params: Record<string, string>) => { ran.push(`${id}:${params.symbol ?? ''}`); return { id, title: id, source: id === 'equities.advis0r' ? 'advis0r.com' : 'Nasdaq', text: 'rows' }; } };
    const p = await prepareAnalyst({ question: 'is this a good buy?', cards: [{ id: 'equities.snapshot', params: { symbol: 'NVDA' } }] }, deps);
    expect(ran).toEqual(['equities.snapshot:NVDA', 'equities.advis0r:NVDA']);
    expect(p.sources.map((s) => s.source)).toEqual(['Nasdaq', 'advis0r.com']);
    expect(p.userCompact).toContain('Source: advis0r.com');
  });
});

describe('a whole-security question gets a complete report', () => {
  const deps = { search: async () => [hit('company', 'NVDA')], runCard: async (id: string) => ({ id, title: id, source: 'x', text: 'rows' }) };

  it('recognises the question', () => {
    for (const q of ['is this a good buy?', 'should i buy more nvidia stock?', 'Is NVDA worth buying', 'give me a complete report on AMD', 'full analysis of TSLA', 'what do you think about ETH', 'buy or sell?', 'bull and bear case for AAPL']) expect(REPORT_QUESTION.test(q), q).toBe(true);
    for (const q of ['what is the dividend yield', 'where is NVDA support?', 'is the 2s10s curve inverted', 'how did earnings look']) expect(REPORT_QUESTION.test(q), q).toBe(false);
  });

  it('picks the overview plus the technical read, and advis0r rides along', async () => {
    const p = await prepareAnalyst({ question: 'is NVDA a good buy?' }, deps);
    const ids = p.sources.map((s) => s.id);
    expect(ids).toContain('technicals.summary');
    expect(ids.at(-1)).toBe('equities.advis0r');
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(ids.length).toBeLessThanOrEqual(5);
  });

  it('is answered with the report prompt: fixed sections, no buy or sell instruction', async () => {
    const p = await prepareAnalyst({ question: 'is this a good buy?', cards: [{ id: 'equities.snapshot', params: { symbol: 'NVDA' } }] }, deps);
    expect(p.report).toBe(true);
    expect(p.system).toBe(REPORT_PROMPT);
    for (const h of ['## Bottom line', '## Price and trend', '## Valuation and fundamentals', '## advis0r research', '## Catalysts', '## Risks', '## What would change the picture', '## Sources']) expect(REPORT_PROMPT).toContain(h);
    expect(REPORT_PROMPT).toContain('Do not tell the user to buy, sell or hold');
    const ask = vi.fn(async (_req: { system: string }) => ({ text: '## Bottom line\nMixed.', model: 'qwen', inputTokens: 1, outputTokens: 1 }));
    await answerAnalyst(p, { c0mpute: ask as never, apiKey: '', model: 'claude-opus-5-5', fetchImpl: (async () => ({ ok: false, status: 500, text: async () => '' })) as never });
    expect(ask.mock.calls[0][0].system).toBe(REPORT_PROMPT);
  });

  it('other questions, and report wording with no security in the cards, keep the short answer', async () => {
    const none = { search: async () => [], runCard: deps.runCard };
    expect((await prepareAnalyst({ question: 'where is NVDA support?' }, deps)).system).toBe(SYSTEM_PROMPT);
    const macro = await prepareAnalyst({ question: 'is this a good buy?', cards: [{ id: 'rates.curve' }] }, none);
    expect(macro.report).toBe(false);
    expect(macro.system).toBe(SYSTEM_PROMPT);
  });
});

describe('finding the security a question names', () => {
  // A search that only knows symbols and one company name, like the real one: a whole sentence matches nothing.
  const known: Record<string, SearchHit> = { NVDA: hit('company', 'NVDA'), nvidia: hit('company', 'NVDA'), 'BTC-USD': hit('crypto', 'BTC-USD'), AMD: hit('company', 'AMD') };
  const asked: string[] = [];
  const search = async (q: string) => {
    asked.push(q);
    return known[q] ? [{ kind: 'dashboard', label: 'x', dashboard: 'x' } as SearchHit, known[q]] : [];
  };

  it('finds a ticker inside a sentence, which a whole-sentence search missed', async () => {
    asked.length = 0;
    expect((await findSecurity('where is NVDA support?', search))?.label).toBe('NVDA');
    expect(asked[0]).toBe('NVDA');
    expect((await findSecurity('is $amd overbought', search))?.label).toBe('AMD');
    expect((await findSecurity('is BTC-USD breaking out', search))?.label).toBe('BTC-USD');
  });

  it('finds a company by name, and does not search filler words', async () => {
    asked.length = 0;
    expect((await findSecurity('should i buy more nvidia stock?', search))?.label).toBe('NVDA');
    expect(asked).not.toContain('should');
    expect(asked).not.toContain('stock');
  });

  it('finds nothing in a question about no security', async () => {
    expect(await findSecurity('is this a good buy?', search)).toBeUndefined();
    expect(await findSecurity('is the yield curve still inverted', search)).toBeUndefined();
  });

  it('gives the question its own cards instead of a default symbol', async () => {
    const cards = await pickCards('where is NVDA support?', { search });
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) expect(c.params).toEqual({ symbol: 'NVDA' });
  });
});

