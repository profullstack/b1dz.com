import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRememberedKraken, saveRememberedKraken } from './astra-kraken-access.js';

const mocks = vi.hoisted(() => ({ from: vi.fn(), update: vi.fn(), eq: vi.fn(), is: vi.fn(), select: vi.fn(), maybeSingle: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from }) }));

describe('remembered Astra Kraken credentials', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('ASTRA_KRAKEN_WRAP_KEY', 'ab'.repeat(32));
    mocks.from.mockReturnValue({ update: mocks.update });
    mocks.update.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ eq: mocks.eq, is: mocks.is });
    mocks.is.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ maybeSingle: mocks.maybeSingle });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('stores encrypted Kraken credentials that only open for the account that saved them', async () => {
    const grant = { request_id: 'pending-grant', cipher: null };
    const credentials = { key: 'fixture-key', secret: 'fixture-secret' };
    mocks.maybeSingle.mockResolvedValue({ data: { request_id: grant.request_id } });

    expect(await saveRememberedKraken('linked-user', grant, credentials)).toBe(true);
    expect(mocks.from).toHaveBeenCalledWith('astra_kraken_access');
    expect(mocks.eq.mock.calls).toEqual([['user_id', 'linked-user'], ['request_id', grant.request_id]]);
    expect(mocks.is).toHaveBeenCalledWith('cipher', null);
    const saved = { ...grant, cipher: mocks.update.mock.calls[0]![0].cipher };
    expect(JSON.stringify(saved.cipher)).not.toContain(credentials.secret);
    expect(await readRememberedKraken('linked-user', saved)).toEqual(credentials);
    await expect(readRememberedKraken('other-user', saved)).rejects.toThrow();
  });
});
