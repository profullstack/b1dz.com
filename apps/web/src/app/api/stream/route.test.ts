import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@b1dz/core', () => ({ getRuntimeSourceState: async () => null }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-without-a-feed' } }, error: null }) } }),
}));

import { GET } from './route';

describe('console event stream', () => {
  it('opens immediately when the account has no worker data', async () => {
    const req = new NextRequest('https://b1dz.com/api/stream', { headers: { Authorization: 'Bearer test-token' } });
    const response = await GET(req);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const reader = response.body!.getReader();
    try {
      const initial = await reader.read();
      expect(new TextDecoder().decode(initial.value)).toBe(': ping\n\n');
    } finally {
      await reader.cancel();
    }
  });
});
