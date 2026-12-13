import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), from: vi.fn(), checkout: vi.fn(), coinpayConfigured: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({
  authenticate: mocks.authenticate,
  unauthorized: () => Response.json({}, { status: 401 }),
}));
vi.mock('@/lib/supabase', () => ({ createAdminSupabase: () => ({ from: mocks.from }) }));
vi.mock('@/lib/coinpay-client', () => ({ coinpayConfigured: mocks.coinpayConfigured, createCheckoutForPlugin: mocks.checkout }));

import { POST } from './route';
import { POST as renew } from '../renew/route';

function trialRequest() {
  return new NextRequest('https://b1dz.com/api/store/install', {
    method: 'POST',
    body: JSON.stringify({ pluginId: 'astra-trading', trialDays: 365 }),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('Astra Trading trial', () => {
  it('requires an authenticated account', async () => {
    mocks.authenticate.mockResolvedValue(null);
    expect((await POST(trialRequest())).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('grants exactly 30 days without checkout and leaves the original row when retried', async () => {
    vi.setSystemTime(new Date('2026-12-01T14:30:00Z'));
    mocks.authenticate.mockResolvedValue({ userId: 'buyer-id', email: null });
    const readClaim = vi.fn()
      .mockResolvedValueOnce({ data: { paid_until: '2026-12-31T14:30:00.000Z' }, error: null })
      .mockResolvedValue({ data: null, error: null });
    const upsert = vi.fn(() => ({ select: () => ({ maybeSingle: readClaim }) }));
    mocks.from.mockReturnValue({ upsert });

    const [first, duplicate] = await Promise.all([POST(trialRequest()), POST(trialRequest())]);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ installed: true, trialEndsAt: '2026-12-31T14:30:00.000Z' });
    expect(duplicate.status).toBe(409);
    expect(mocks.from).toHaveBeenCalledWith('user_installed_plugins');
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'buyer-id', plugin_id: 'astra-trading', status: 'active', paid_until: '2026-12-31T14:30:00.000Z',
    }), { onConflict: 'user_id,plugin_id', ignoreDuplicates: true });

    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    expect((await POST(trialRequest())).status).toBe(409);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  it('opens a $199 checkout only when the customer asks to renew', async () => {
    const installation = { plugin_id: 'astra-trading', status: 'active', paid_until: '2026-12-31T14:30:00.000Z', version: '1.0.0' };
    const client = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: installation, error: null }) }) }) }) }) };
    mocks.authenticate.mockResolvedValue({ userId: 'buyer-id', email: 'buyer@example.com', client });
    mocks.coinpayConfigured.mockReturnValue(true);
    mocks.checkout.mockResolvedValue({ invoiceId: 'invoice-id', amountUsd: 199 });

    const response = await renew(trialRequest());
    expect(response.status).toBe(200);
    expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({ pluginId: 'astra-trading', amountUsd: 199, kind: 'renew' }));
  });
});
