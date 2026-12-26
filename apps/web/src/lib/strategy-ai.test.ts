import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { generateStrategy, type FetchLike, type GenerateInput } from './strategy-ai';

const input: GenerateInput = {
  niches: 'AI, semiconductors',
  goal: 'steady growth',
  knobs: { risk: 7, horizon: 4, frequency: 6, assetFocus: 8 },
};

/** A fetch stub that returns the given model text in the chat completions shape. */
function fetchReturning(...texts: string[]): FetchLike {
  let i = 0;
  return vi.fn(async () => {
    const text = texts[Math.min(i++, texts.length - 1)]!;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: text } }] }),
    };
  });
}

const validDoc = {
  definition: {
    tsp: '0.1',
    id: 'ai-rsi',
    name: 'AI RSI Dip',
    assetClasses: ['crypto'],
    definition: { kind: 'template', template: 'mean-reversion', params: { oversold: 35 } },
  },
  description: 'Buys oversold dips in AI/semis names.',
};

describe('generateStrategy', () => {
  beforeEach(() => {
    vi.stubEnv('C0MPUTE_API_KEY', 'ik_live_test');
    vi.stubEnv('C0MPUTE_DISABLED', '');
    vi.stubEnv('C0MPUTE_MODELS', 'a');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.unstubAllEnvs());

  it('returns a validated definition + description on a good response', async () => {
    const fetchImpl = fetchReturning(JSON.stringify(validDoc));
    const res = await generateStrategy(input, { fetchImpl });
    expect((res.definition as { id: string }).id).toBe('ai-rsi');
    expect(res.description).toMatch(/oversold/);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('repairs once when the first document is invalid', async () => {
    const bad = JSON.stringify({ definition: { tsp: '0.1', id: 'x', name: 'X' }, description: '' }); // missing definition body
    const fetchImpl = fetchReturning(bad, JSON.stringify(validDoc));
    const res = await generateStrategy(input, { fetchImpl });
    expect((res.definition as { id: string }).id).toBe('ai-rsi');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('throws after a second invalid attempt', async () => {
    const bad = JSON.stringify({ definition: { kind: 'nope' } });
    const fetchImpl = fetchReturning(bad, bad);
    await expect(generateStrategy(input, { fetchImpl })).rejects.toThrow(/invalid strategy/);
  });

  it('tolerates prose around the JSON object', async () => {
    const text = `Here you go:\n${JSON.stringify(validDoc)}\nHope that helps!`;
    const res = await generateStrategy(input, { fetchImpl: fetchReturning(text) });
    expect((res.definition as { id: string }).id).toBe('ai-rsi');
  });

  it('throws without a c0mpute key, whatever paid key is set', async () => {
    vi.stubEnv('C0MPUTE_API_KEY', '');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant');
    await expect(
      generateStrategy(input, { fetchImpl: fetchReturning('{}') }),
    ).rejects.toThrow(/not configured/);
  });

  it('surfaces an HTTP error from the model', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: false, status: 500, text: async () => 'boom' });
    await expect(generateStrategy(input, { fetchImpl })).rejects.toThrow(/http 500/);
  });

  it('tries the next c0mpute model after a refusal or a bad document, peers only', async () => {
    vi.stubEnv('C0MPUTE_MODELS', 'a,b');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant');
    const seen: { url: string; model: string; p2p: boolean }[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      const body = JSON.parse(init.body!);
      seen.push({ url, model: body.model, p2p: body.p2p_only });
      if (body.model === 'a') return { ok: false, status: 503, text: async () => 'no live node' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(validDoc) } }] }) };
    };
    expect(((await generateStrategy(input, { fetchImpl })).definition as { id: string }).id).toBe('ai-rsi');
    const url = 'https://infernetprotocol.com/v1/chat/completions';
    expect(seen).toEqual([{ url, model: 'a', p2p: true }, { url, model: 'b', p2p: true }]);
  });

  it('C0MPUTE_DISABLED turns it off', async () => {
    vi.stubEnv('C0MPUTE_DISABLED', '1');
    await expect(generateStrategy(input, { fetchImpl: fetchReturning('{}') })).rejects.toThrow(/not configured/);
  });
});
