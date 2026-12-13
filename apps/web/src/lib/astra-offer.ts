import { createHash, createHmac } from 'node:crypto';
import { createAdminSupabase } from './supabase';

export type AstraOffer = 'monthly' | 'newsletter';

export function newsletterHash(email: string): string {
  const secret = process.env.ASTRA_NEWSLETTER_HASH_KEY;
  if (!secret) throw new Error('Newsletter verification is unavailable');
  return createHmac('sha256', secret).update(email.trim().toLowerCase()).digest('hex');
}

export async function getAstraOffer(userId: string, installed: boolean): Promise<AstraOffer | null> {
  if (!process.env.ASTRA_NEWSLETTER_HASH_KEY) return null;
  const admin = createAdminSupabase();
  const existing = await admin.from('astra_offers').select('variant').eq('user_id', userId).maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data) return existing.data.variant as AstraOffer;
  if (installed || process.env.ASTRA_OFFER_EXPERIMENT !== '1') return null;

  // Don't expose a waiver when the source of eligibility is unavailable.
  const snapshot = await admin.from('astra_newsletter_snapshot').select('synced_at').eq('id', true).maybeSingle();
  if (snapshot.error) throw snapshot.error;
  if (!snapshot.data || Date.now() - Date.parse(snapshot.data.synced_at) > 30 * 60_000) return null;

  const variant = createHash('sha256').update(`astra-newsletter-v1:${userId}`).digest()[0]! < 128 ? 'monthly' : 'newsletter';
  const { error } = await admin.from('astra_offers')
    .upsert({ user_id: userId, variant }, { onConflict: 'user_id', ignoreDuplicates: true });
  if (error) throw error;
  return variant;
}

export async function astraWaiverUntil(userId: string): Promise<string | null> {
  if (!process.env.ASTRA_NEWSLETTER_HASH_KEY) return null;
  const { data, error } = await createAdminSupabase().rpc('astra_newsletter_access', { account_ids: [userId] });
  if (error) throw error;
  return data?.[0]?.paid_until ?? null;
}

export async function claimAstraWaiver(userId: string, email: string): Promise<'active' | 'unconfirmed' | 'claimed' | 'unavailable'> {
  const db = createAdminSupabase();
  const hash = newsletterHash(email);
  const { data, error } = await db.rpc('claim_astra_newsletter_waiver', {
    account_id: userId, expected_address: email, digest: hash,
  });
  if (error?.code === '23505') return 'claimed';
  if (error) throw error;
  return data;
}
