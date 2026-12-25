import { describe, expect, it, vi } from 'vitest';
import { checkExchange, isCheckableExchange, keyHints } from './exchange-check.js';
import type { UserConfigState } from './user-config.js';

const state = (status: string, secrets: Record<string, string> = {}) => async () => ({
  status, config: { userId: 'u', getUserSecret: (k: string) => secrets[k], getUserPlain: () => undefined },
}) as unknown as UserConfigState;
const keys = { GEMINI_API_KEY: 'account-k', GEMINI_API_SECRET: 's' };

describe('checkExchange', () => {
  it('accepts only known exchanges', () => {
    expect(isCheckableExchange('gemini')).toBe(true);
    expect(isCheckableExchange('toString')).toBe(false);
  });

  it('never calls the exchange when locked or without keys', async () => {
    const balance = vi.fn();
    expect(await checkExchange('u', 'gemini', state('locked'), balance)).toEqual({ status: 'locked' });
    expect(await checkExchange('u', 'gemini', state('unlocked'), balance)).toEqual({ status: 'missing-keys' });
    expect(balance).not.toHaveBeenCalled();
  });

  it('reads the balance with the user keys and reports failures', async () => {
    const seen = async () => ({ KEY: process.env.GEMINI_API_KEY ?? '' });
    expect(await checkExchange('u', 'gemini', state('unlocked', keys), seen)).toEqual({ status: 'ready', balances: { KEY: 'account-k' } });
    expect(process.env.GEMINI_API_KEY).toBeUndefined();
    const fail = async () => { throw new Error('Gemini /v1/balances: InvalidSignature'); };
    expect(await checkExchange('u', 'gemini', state('unlocked', keys), fail)).toEqual({
      status: 'error', error: 'Gemini /v1/balances: InvalidSignature',
      hints: ['GEMINI_API_KEY: 9 characters', 'GEMINI_API_SECRET: 1 characters'],
    });
  });

  it('updates dependents only after the key works', async () => {
    const onReady = vi.fn(async () => { throw new Error('db down'); });
    expect(await checkExchange('u', 'gemini', state('unlocked', keys), async () => ({}), onReady)).toEqual({ status: 'ready', balances: {} });
    expect(onReady).toHaveBeenCalledWith('u');
    onReady.mockClear();
    await checkExchange('u', 'gemini', state('unlocked', keys), async () => { throw new Error('x'); }, onReady);
    expect(onReady).not.toHaveBeenCalled();
  });

  it('describes a bad paste without revealing it', () => {
    expect(keyHints([['K', 'abc '], ['S', 'a b']])).toEqual(['K: 3 characters, had spaces around it', 'S: 3 characters, has spaces inside']);
    expect(keyHints([['K', 'abc'], ['S', 'abc\n']])).toContain('the key and the secret are the same value');
  });
});
