import { describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@b1dz/research';
import { C0MPUTE_CARD_CHARS, REPORT_PROMPT, REPORT_QUESTION, SYSTEM_PROMPT, answerAnalyst, findSecurity, pickCards, prepareAnalyst, TECHNICAL_QUESTION, withAdvis0r, type C0mputeAsk } from './analyst';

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

describe('answers on c0mpute only', () => {
  const deps = { search: async () => [], runCard: async (id: string) => ({ id, title: id, source: 'FRED', text: 'x'.repeat(9000) }) };
  const prep = () => prepareAnalyst({ question: 'is the curve inverted?', cards: [{ id: 'rates.curve' }] }, deps);
  const c0 = (text: string): C0mputeAsk & ReturnType<typeof vi.fn> => vi.fn(async () => ({ text, model: 'qwen3.8:9b', inputTokens: 900, outputTokens: 120 })) as never;

  it('cuts each card to fit a small context', async () => {
    const p = await prep();
    expect(p.user.length).toBeLessThan(C0MPUTE_CARD_CHARS + 400);
    expect(p.user).toContain('Question: is the curve inverted?');
    expect(p.user).toContain('Source: FRED');
  });

  it('answers at no cost', async () => {
    const a = await answerAnalyst(await prep(), c0('Inverted since March.'));
    expect(a).toEqual({ answer: 'Inverted since March.', model: 'c0mpute:qwen3.8:9b', usage: { input_tokens: 900, output_tokens: 120 }, costUsd: 0 });
  });

  it('throws when c0mpute fails or says nothing, and calls no paid provider', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(answerAnalyst(await prep(), (async () => { throw new Error('no free node'); }) as never)).rejects.toThrow(/no free node/);
    await expect(answerAnalyst(await prep(), c0('   '))).rejects.toThrow(/no text/);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
    vi.unstubAllEnvs();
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
    expect(p.user).toContain('Source: advis0r.com');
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
    await answerAnalyst(p, ask as never);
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

