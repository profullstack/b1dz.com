import type { NextRequest } from 'next/server';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { astraWaiverUntil } from '@/lib/astra-offer';
import { createAdminSupabase } from '@/lib/supabase';
import { getAstraInstall, hasAstraAccess } from '@/lib/astra-trading';
import { ASTRA_PAPER_PRESETS } from '@b1dz/core/astra-paper';
import { PaperConflict, paperPortfolios, updatePaperPortfolio } from '@b1dz/storage-supabase/astra-paper';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

async function handle(req: NextRequest, write: boolean) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  try {
    if (!hasAstraAccess(await getAstraInstall(auth.client, auth.userId)) && !await astraWaiverUntil(auth.userId)) {
      return Response.json({ error: 'Astra Trading access required' }, { status: 403, headers });
    }

    if (!write) return Response.json(await paperPortfolios(auth.client, auth.userId), { headers });
    const body = await req.json().catch(() => null) as { action?: unknown; strategy?: unknown } | null;
    if (body?.action === 'sync') return Response.json(await paperPortfolios(auth.client, auth.userId), { headers });
    const preset = ASTRA_PAPER_PRESETS.find(({ id }) => id === body?.strategy);
    if (!preset || (body?.action !== 'enable' && body?.action !== 'pause')) {
      return Response.json({ error: 'Choose a strategy and an action' }, { status: 400, headers });
    }
    const state = await updatePaperPortfolio(auth.client, auth.userId, preset, body.action);
    if (body.action === 'enable' && process.env.ASTRA_OFFER_EXPERIMENT === '1') {
      const tracked = await createAdminSupabase().from('astra_offers').update({ activated_at: new Date().toISOString() })
        .eq('user_id', auth.userId).is('activated_at', null);
      if (tracked.error) console.error('[astra-offer] could not record activation', tracked.error.code);
    }
    return Response.json({ id: preset.id, state }, { headers });
  } catch (error) {
    if (error instanceof PaperConflict) return Response.json({ error: error.message }, { status: 409, headers });
    console.error('[astra-paper]', error);
    return Response.json({ error: 'Paper strategies are temporarily unavailable' }, { status: 503, headers });
  }
}

export const GET = (req: NextRequest) => handle(req, false);
export const POST = (req: NextRequest) => handle(req, true);
