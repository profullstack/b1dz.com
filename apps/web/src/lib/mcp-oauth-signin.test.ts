import { describe, expect, it } from 'vitest';
import { signInRedirect } from './mcp-oauth';
import { safeNext } from './coinpay-signin';

// What the b1dz overlord extension sends (client ids and challenges at their real lengths).
const params = {
  response_type: 'code',
  client_id: `b1dz_client_${'a'.repeat(32)}`,
  redirect_uri: `https://${'b'.repeat(32)}.chromiumapp.org/oauth`,
  code_challenge: 'c'.repeat(43),
  code_challenge_method: 'S256',
  state: 'd'.repeat(22),
  scope: 'mcp',
};

describe('signInRedirect (signed-out /oauth/authorize)', () => {
  it('goes to /login by default and comes back to the same request', () => {
    const to = new URL(signInRedirect(params), 'https://b1dz.com');
    expect(to.pathname).toBe('/login');
    const back = new URL(to.searchParams.get('next')!, 'https://b1dz.com');
    expect(back.pathname).toBe('/oauth/authorize');
    expect(Object.fromEntries(back.searchParams)).toEqual(params);
  });

  it('provider=coinpay goes straight to CoinPay sign-in, then back to b1dz consent', () => {
    const to = new URL(signInRedirect(params, 'coinpay'), 'https://b1dz.com');
    expect(to.pathname).toBe('/api/v1/coinpay/oauth/start');
    expect(to.searchParams.get('mode')).toBeNull(); // login mode: binds by CoinPay account id
    const next = to.searchParams.get('next')!;
    // The CoinPay start route keeps it (same-site path, under its length cap) ...
    expect(safeNext(next)).toBe(next);
    const back = new URL(next, 'https://b1dz.com');
    expect(back.pathname).toBe('/oauth/authorize');
    // ... and the hint is not carried back, so it cannot loop.
    expect(back.searchParams.has('provider')).toBe(false);
    expect(Object.fromEntries(back.searchParams)).toEqual(params);
  });

  it('ignores any other provider value', () => {
    expect(signInRedirect(params, 'evil.example')).toMatch(/^\/login\?next=/);
  });
});
