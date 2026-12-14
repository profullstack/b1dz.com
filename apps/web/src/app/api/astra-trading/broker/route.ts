import type { NextRequest } from 'next/server';
import { parseAstraLimits } from '@b1dz/core/astra-live';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { astraWaiverUntil } from '@/lib/astra-offer';
import { daemonAstraKraken } from '@/lib/daemon-control';
import { getAstraInstall, hasAstraAccess } from '@/lib/astra-trading';
import { createAdminSupabase } from '@/lib/supabase';

const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  const db = createAdminSupabase();
  const [profile, orders, krakenStatus, krakenAccess] = await Promise.all([
    db.from('astra_broker_profiles').select('broker, mode, order_usd, exposure_usd, daily_usd, price_bps, enabled')
      .eq('user_id', auth.userId).maybeSingle(),
    db.from('astra_broker_orders').select('broker, mode, symbol, side, status, executed_usd, profit_usd, fee_preview_usd, created_at')
      .eq('user_id', auth.userId).order('created_at', { ascending: false }).limit(10),
    daemonAstraKraken(auth.userId),
    db.from('astra_kraken_access').select('request_id').eq('user_id', auth.userId).maybeSingle(),
  ]);
  if (profile.error || orders.error || krakenAccess.error) return reply({ error: 'Broker settings are temporarily unavailable' }, 503);
  return reply({ profile: profile.data, orders: orders.data, krakenStatus, rememberKraken: !!krakenAccess.data });
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (origin && origin !== req.nextUrl.origin && origin !== 'https://b1dz.com') return reply({ error: 'Invalid origin' }, 403);
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  const db = createAdminSupabase();
  const input = await req.json().catch(() => null);
  try {
    if (input?.action === 'pause') {
      const paused = await db.from('astra_broker_profiles').update({ enabled: false, updated_at: new Date().toISOString() })
        .eq('user_id', auth.userId);
      if (paused.error) throw paused.error;
      return reply({ ok: true });
    }

    if (input?.action === 'forget-kraken') {
      const forgot = await db.from('astra_kraken_access').delete().eq('user_id', auth.userId);
      if (forgot.error) throw forgot.error;
      return reply({ ok: true });
    }

    if (!hasAstraAccess(await getAstraInstall(auth.client, auth.userId)) && !await astraWaiverUntil(auth.userId)) {
      return reply({ error: 'Astra Trading access required' }, 403);
    }
    if (input?.action === 'remember-kraken') {
      const remembered = await db.from('astra_kraken_access')
        .upsert({ user_id: auth.userId }, { onConflict: 'user_id', ignoreDuplicates: true });
      if (remembered.error) throw remembered.error;
      await daemonAstraKraken(auth.userId, true);
      return reply({ ok: true });
    }
    if (input?.action === 'check-kraken') {
      return reply({ krakenStatus: await daemonAstraKraken(auth.userId, true) });
    }

    const limits = parseAstraLimits(input?.limits);
    if (!limits || !['enable', 'save'].includes(input?.action)) return reply({ error: 'Enter valid broker and order limits' }, 400);
    const enable = input.action === 'enable';
    if (enable && input.confirmed !== true) return reply({ error: 'Confirm the broker and limits before enabling orders' }, 409);
    if (enable && limits.broker === 'kraken') {
      const krakenStatus = await daemonAstraKraken(auth.userId, true);
      if (krakenStatus !== 'ready') return reply({ krakenStatus, error: 'Check your Kraken connection before enabling orders' }, 409);
    }
    const result = await db.rpc('save_astra_broker_settings', {
      account_id: auth.userId, venue: limits.broker, execution: limits.mode, order_cap: limits.orderUsd,
      exposure_cap: limits.exposureUsd, daily_cap: limits.dailyUsd, price_cap: limits.priceBps, active: enable,
    });
    if (result.error) throw result.error;
    if (!result.data) return reply({ error: 'Resolve pending orders or remaining strategy holdings before changing broker mode' }, 409);
    return reply({ ok: true });
  } catch (error) {
    console.warn('[astra-broker] settings update failed', (error as { code?: string }).code ?? 'storage or access error');
    return reply({ error: 'Broker settings are temporarily unavailable' }, 503);
  }
}
