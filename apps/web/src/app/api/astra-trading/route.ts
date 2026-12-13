import type { NextRequest } from 'next/server';
import { astraWaiverUntil } from '@/lib/astra-offer';
import snapshot from '@/data/astra-trading-backtests.json';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { ASTRA_LEARNING_PATH, ASTRA_REVISION, getAstraInstall, hasAstraAccess, isAstraLesson, readAstraLesson } from '@/lib/astra-trading';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();

  try {
    if (!hasAstraAccess(await getAstraInstall(auth.client, auth.userId)) && !await astraWaiverUntil(auth.userId)) {
      return Response.json({ error: 'Astra Trading access required' }, { status: 403, headers });
    }

    if (req.nextUrl.searchParams.get('view') === 'backtests') {
      return Response.json({ revision: ASTRA_REVISION, ...snapshot }, { headers });
    }

    const path = req.nextUrl.searchParams.get('lesson') ?? ASTRA_LEARNING_PATH;
    if (!isAstraLesson(path)) return Response.json({ error: 'Unknown lesson' }, { status: 404, headers });
    return Response.json({ revision: ASTRA_REVISION, path, markdown: await readAstraLesson(path) }, { headers });
  } catch {
    return Response.json({ error: 'Astra Trading is temporarily unavailable' }, { status: 503, headers });
  }
}
