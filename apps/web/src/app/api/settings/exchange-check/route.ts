/** POST { exchange } -> does the signed-in user's saved key work? Balance read only; balances are not returned. */
import type { NextRequest } from 'next/server';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { daemonExchangeCheck } from '@/lib/daemon-control';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  const body = await req.json().catch(() => null) as { exchange?: unknown } | null;
  if (typeof body?.exchange !== 'string') return Response.json({ error: 'exchange required' }, { status: 400 });
  return Response.json(await daemonExchangeCheck(auth.userId, body.exchange), { headers: { 'cache-control': 'no-store' } });
}
