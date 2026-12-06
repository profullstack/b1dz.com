import { describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@b1dz/research';
import { C0MPUTE_CARD_CHARS, answerAnalyst, pickCards, prepareAnalyst, TECHNICAL_QUESTION, type C0mputeAsk, type FetchLike } from './analyst';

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

