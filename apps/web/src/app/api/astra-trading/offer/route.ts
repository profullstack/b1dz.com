import { createHmac, randomInt, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { availableAlertChannels, sendAstraAlert } from '@b1dz/core/astra-alert-delivery';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { astraWaiverUntil, claimAstraWaiver } from '@/lib/astra-offer';
import { getAstraInstall, hasAstraAccess } from '@/lib/astra-trading';
import { createAdminSupabase } from '@/lib/supabase';

const headers = { 'Cache-Control': 'private, no-store' };
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
const otpHash = (secret: string, userId: string, medium: string, code: string) =>
  createHmac('sha256', secret).update(`${userId}:${medium}:${code}`).digest('hex');

export async function GET(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  const { data, error } = await createAdminSupabase().from('astra_contacts')
    .select('channel, address, notify_since').eq('user_id', auth.userId);
  if (error) return reply({ error: 'Alert settings are temporarily unavailable' }, 503);
  return reply({ contacts: data, channels: process.env.ASTRA_CONTACT_SECRET ? availableAlertChannels() : [] });
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (origin && origin !== req.nextUrl.origin && origin !== 'https://b1dz.com') return reply({ error: 'Invalid origin' }, 403);
  const auth = await authenticate(req);
  if (!auth) return unauthorized();
  const input = await req.json().catch(() => null);
  const db = createAdminSupabase();
  const medium = input?.channel;
  const secret = process.env.ASTRA_CONTACT_SECRET;
  const channels = availableAlertChannels();

  try {
    if (input?.action !== 'notify') {
      const [install, offer] = await Promise.all([
        getAstraInstall(auth.client, auth.userId),
        db.from('astra_offers').select('variant').eq('user_id', auth.userId).maybeSingle(),
      ]);
      if (offer.error) throw offer.error;
      if (offer.data?.variant !== 'newsletter' && !hasAstraAccess(install) && !await astraWaiverUntil(auth.userId)) {
        return reply({ error: 'Astra Trading access required' }, 403);
      }
    }

    if (input?.action === 'verify-newsletter') {
      const { data, error } = await db.from('astra_contacts').select('address')
        .eq('user_id', auth.userId).eq('channel', 'email').maybeSingle();
      if (error) throw error;
      if (!data?.address) return reply({ error: 'Verify your newsletter email on b1dz first.' }, 400);
      const state = await claimAstraWaiver(auth.userId, data.address);
      if (state === 'active') return reply({ state });
      const errors = {
        unconfirmed: 'Subscription still unconfirmed. Check your newsletter email and try again in a few minutes.',
        claimed: 'This newsletter subscription is already linked to a b1dz account.',
        unavailable: 'Newsletter verification is temporarily unavailable.',
      };
      return reply({ error: errors[state] }, state === 'unavailable' ? 503 : 409);
    }

    if (input?.action === 'notify') {
      if (medium !== null && !channels.includes(medium)) return reply({ error: 'Choose a supported channel' }, 400);
      const zone = input?.timezone;
      if (typeof zone !== 'string' || zone.length > 80) return reply({ error: 'Invalid time zone' }, 400);
      try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); }
      catch { return reply({ error: 'Invalid time zone' }, 400); }
      const result = await db.rpc('set_astra_alert_channel', { account_id: auth.userId, medium, zone });
      if (result.error) throw result.error;
      return result.data ? reply({ ok: true }) : reply({ error: 'Verify this contact first' }, 400);
    }

    if (!secret || !channels.includes(medium)) return reply({ error: 'Alert channel is unavailable' }, 503);
    if (input?.action === 'request-code') {
      const destination = typeof input.address === 'string' ? input.address.trim().toLowerCase() : '';
      const valid = medium === 'email'
        ? /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(destination) && destination.length <= 254
        : /^\+[1-9]\d{7,14}$/.test(destination);
      if (!valid) return reply({ error: medium === 'sms' ? 'Enter a phone number with country code' : 'Enter a valid email address' }, 400);
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const result = await db.rpc('begin_astra_contact_check', {
        account_id: auth.userId, medium, destination, digest: otpHash(secret, auth.userId, medium, code),
      });
      if (result.error) throw result.error;
      if (!result.data) return reply({ error: 'Wait before requesting another code.' }, 429);
      await sendAstraAlert(medium, destination, 'Your b1dz verification code', `Enter ${code} on b1dz within 15 minutes to verify this contact.${medium === 'sms' ? ' Reply STOP to opt out.' : ''}`, `astra-contact-${randomUUID()}`);
      return reply({ ok: true });
    }
    if (input?.action === 'verify-code') {
      const code = input.code;
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return reply({ error: 'Enter the six-digit code' }, 400);
      const result = await db.rpc('verify_astra_contact', { account_id: auth.userId, medium, digest: otpHash(secret, auth.userId, medium, code) });
      if (result.error) throw result.error;
      return result.data ? reply({ ok: true }) : reply({ error: 'Code invalid or expired' }, 400);
    }
    return reply({ error: 'Choose a valid action' }, 400);
  } catch (error) {
    console.warn('[astra-offer] request failed', (error as { code?: string }).code ?? 'provider or storage error');
    return reply({ error: 'This action is temporarily unavailable' }, 503);
  }
}
