import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_KRAKEN_DEFAULT_LIMITS } from '@b1dz/core/astra-live';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), kraken: vi.fn(), rpc: vi.fn(), from: vi.fn() }));

vi.mock('@/lib/api-auth', () => ({ authenticate: mocks.auth, unauthorized: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/astra-offer', () => ({ astraWaiverUntil: vi.fn() }));
vi.mock('@/lib/astra-trading', () => ({ getAstraInstall: vi.fn(), hasAstraAccess: () => true }));
vi.mock('@/lib/daemon-control', () => ({ daemonAstraKraken: mocks.kraken }));
vi.mock('@/lib/supabase', () => ({ createAdminSupabase: () => ({ rpc: mocks.rpc, from: mocks.from }) }));

const post = (action: string, confirmed?: boolean) => POST(new NextRequest('https://b1dz.com/api/astra-trading/broker', {
  method: 'POST', body: JSON.stringify({ action, confirmed, limits: ASTRA_KRAKEN_DEFAULT_LIMITS }),
}));

describe('Kraken live enrollment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ userId: 'linked-user', client: {} });
    mocks.rpc.mockResolvedValue({ data: true });
  });

  it('lets users save Kraken starter limits without authorizing orders', async () => {
    expect((await post('save')).status).toBe(200);
    expect(mocks.kraken).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('save_astra_broker_settings', {
      account_id: 'linked-user', venue: 'kraken', execution: 'live',
      order_cap: 25, exposure_cap: 100, daily_cap: 50, price_cap: 50, active: false,
    });
  });

  it('requests a persistent connection for the signed-in account without activating orders', async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({ upsert });
    mocks.kraken.mockResolvedValueOnce('locked');
    expect((await post('remember-kraken')).status).toBe(200);
    expect(mocks.from).toHaveBeenCalledWith('astra_kraken_access');
    expect(upsert).toHaveBeenCalledWith({ user_id: 'linked-user' }, { onConflict: 'user_id', ignoreDuplicates: true });
    expect(mocks.kraken).toHaveBeenCalledWith('linked-user', true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('revokes the saved connection scoped to the signed-in account', async () => {
    const eq = vi.fn().mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({ delete: () => ({ eq }) });
    expect((await post('forget-kraken')).status).toBe(200);
    expect(mocks.from).toHaveBeenCalledWith('astra_kraken_access');
    expect(eq).toHaveBeenCalledWith('user_id', 'linked-user');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('requires both explicit opt-in and verified permissions on the user’s connection', async () => {
    expect((await post('enable')).status).toBe(409);
    expect(mocks.kraken).not.toHaveBeenCalled();

    mocks.kraken.mockResolvedValueOnce('permissions');
    const blocked = await post('enable', true);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ krakenStatus: 'permissions' });
    expect(mocks.kraken).toHaveBeenCalledWith('linked-user', true);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.kraken.mockResolvedValueOnce('ready');
    expect((await post('enable', true)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('save_astra_broker_settings', expect.objectContaining({ active: true }));
  });
});
