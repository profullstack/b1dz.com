/**
 * "Do my saved exchange keys work?" Reads the balance with the user's own
 * unsealed keys and reports the result. Read-only by construction: it only
 * ever calls the balance endpoints, never a trading worker.
 */
import { getBalance as krakenBalance, getBinanceBalance, getGeminiBalance } from '@b1dz/source-crypto-arb';
import { syncAstraKraken } from './astra-brokers.js';
import { applyEnvOverlay, loadUserConfigState, type UserConfigState } from './user-config.js';

const EXCHANGES = {
  kraken: { keys: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'], balance: krakenBalance },
  'binance-us': { keys: ['BINANCE_US_API_KEY', 'BINANCE_US_API_SECRET'], balance: getBinanceBalance },
  gemini: { keys: ['GEMINI_API_KEY', 'GEMINI_API_SECRET'], balance: getGeminiBalance },
} as const;

export type CheckableExchange = keyof typeof EXCHANGES;
export type ExchangeCheck =
  | { status: 'ready'; balances: Record<string, string> }
  | { status: 'locked' | 'missing-keys' }
  | { status: 'error'; error: string; hints: string[] };

export const isCheckableExchange = (value: unknown): value is CheckableExchange =>
  typeof value === 'string' && Object.hasOwn(EXCHANGES, value);

/** What a bad paste looks like, without revealing any part of the value. */
export function keyHints(pairs: Array<[string, string]>): string[] {
  const hints = pairs.map(([name, value]) => {
    const inner = value.trim();
    return `${name}: ${inner.length} characters${inner !== value ? ', had spaces around it' : ''}${/\s/.test(inner) ? ', has spaces inside' : ''}`;
  });
  if (new Set(pairs.map(([, value]) => value.trim())).size < pairs.length) hints.push('the key and the secret are the same value');
  return hints;
}

export async function checkExchange(
  userId: string, exchange: CheckableExchange,
  loadState: (userId: string) => Promise<UserConfigState> = loadUserConfigState,
  balance: () => Promise<Record<string, string>> = EXCHANGES[exchange].balance,
  onReady: (userId: string) => Promise<unknown> = exchange === 'kraken' ? syncAstraKraken : async () => {},
): Promise<ExchangeCheck> {
  const state = await loadState(userId);
  if (state.status === 'locked' || state.status === 'legacy') return { status: 'locked' };
  if (EXCHANGES[exchange].keys.some((key) => !state.config.getUserSecret(key))) return { status: 'missing-keys' };
  try {
    const balances = await applyEnvOverlay(state.config, balance);
    // Astra keeps its own copy of the Kraken key; a working new key replaces it.
    await onReady(userId).catch(() => console.warn('[exchange-check] could not update the always-on Kraken connection'));
    return { status: 'ready', balances };
  } catch (error) {
    return {
      status: 'error', error: (error as Error).message.slice(0, 200),
      hints: keyHints(EXCHANGES[exchange].keys.map((key) => [key, state.config.getUserSecret(key) ?? ''])),
    };
  }
}
