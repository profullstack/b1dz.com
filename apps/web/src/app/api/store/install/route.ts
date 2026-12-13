/**
 * POST /api/store/install
 *
 * - free          → insert user_installed_plugins row, paid_until=null
 * - subscription  → start the configured trial or open a CoinPay hosted checkout
 * - revshare      → insert active row, no paid_until (settled out-of-band)
 *
 * Rejects coming-soon entries; rejects duplicate active install (409).
 */
import type { NextRequest } from 'next/server';
import { PLUGIN_CATALOG } from '@b1dz/core';
import { authenticate, unauthorized } from '@/lib/api-auth';
import { createAdminSupabase } from '@/lib/supabase';
import { coinpayConfigured, createCheckoutForPlugin } from '@/lib/coinpay-client';

export const dynamic = 'force-dynamic';

interface ExistingRow {
  plugin_id: string;
  status: string;
  paid_until: string | null;
}

export async function POST(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();

  const body = await req.json().catch(() => null) as { pluginId?: unknown } | null;
  const pluginId = typeof body?.pluginId === 'string' ? body.pluginId : '';
  if (!pluginId) return Response.json({ error: 'pluginId required' }, { status: 400 });

  const entry = PLUGIN_CATALOG.find((e) => e.manifest.id === pluginId);
  if (!entry) return Response.json({ error: `unknown plugin: ${pluginId}` }, { status: 404 });

  if (entry.status === 'coming-soon') {
    return Response.json({ error: 'plugin is not yet available' }, { status: 400 });
  }

  const pricing = entry.pricing;
  const version = entry.manifest.version;
  const admin = createAdminSupabase();

  if (pricing.model === 'subscription' && entry.trialDays) {
    const now = Date.now();
    const trialEndsAt = new Date(now + entry.trialDays * 86_400_000).toISOString();
    const { data, error } = await admin.from('user_installed_plugins').upsert({
      user_id: auth.userId,
      plugin_id: pluginId,
      version,
      status: 'active',
      paid_until: trialEndsAt,
      installed_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
    }, { onConflict: 'user_id,plugin_id', ignoreDuplicates: true }).select('paid_until').maybeSingle();

    // The permanent install row is also the trial claim. Never overwrite an
    // existing expiry, even if this request races another click or a renewal.
    if (error) return Response.json({ error: 'Could not start the trial. Please try again.' }, { status: 500 });
    if (!data) return Response.json({ error: 'This account already has an installation. Refresh to see its status.' }, { status: 409 });
    return Response.json({ installed: true, trialEndsAt: data.paid_until });
  }

  // Reject duplicate active install
  // Service role, scoped to auth.userId below: users have no write grant on
  // user_installed_plugins (paid_until is the paid gate).
  const c = admin as unknown as {
    from: (t: string) => {
      select: (s: string) => {
        eq: (col: string, val: string) => {
          eq: (col2: string, val2: string) => {
            maybeSingle: () => Promise<{ data: ExistingRow | null; error: { message: string } | null }>;
          };
        };
      };
      insert: (r: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
    };
  };
  const existing = await c.from('user_installed_plugins')
    .select('plugin_id, status, paid_until')
    .eq('user_id', auth.userId)
    .eq('plugin_id', pluginId)
    .maybeSingle();

  if (existing.error) return Response.json({ error: existing.error.message }, { status: 500 });
  if (existing.data && existing.data.status === 'active') {
    const stillPaid = !existing.data.paid_until || new Date(existing.data.paid_until).getTime() > Date.now();
    if (stillPaid) return Response.json({ error: 'plugin already installed' }, { status: 409 });
  }

  if (pricing.model === 'free' || pricing.model === 'revshare') {
    const insert = await c.from('user_installed_plugins').insert({
      user_id: auth.userId,
      plugin_id: pluginId,
      version,
      status: 'active',
      paid_until: null,
      installed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (insert.error) {
      // Treat duplicate-key as success-ish (idempotent install)
      if (/duplicate key/i.test(insert.error.message)) return Response.json({ installed: true });
      return Response.json({ error: insert.error.message }, { status: 500 });
    }
    return Response.json({ installed: true, model: pricing.model });
  }

  // subscription: hosted CoinPay checkout (any coin or PayPal)
  if (!coinpayConfigured()) {
    return Response.json(
      { error: 'Coinpay payment processor not configured on this server' },
      { status: 503 },
    );
  }
  if (!auth.email) {
    return Response.json({ error: 'your account needs an email address to check out' }, { status: 400 });
  }

  try {
    const invoice = await createCheckoutForPlugin({
      userId: auth.userId,
      email: auth.email,
      pluginId,
      amountUsd: pricing.usdPerMonth,
      description: `b1dz: ${entry.manifest.name}, monthly subscription`,
      kind: 'install',
      // Service role: users cannot write invoices themselves (RLS has no write policy).
      client: admin,
    });
    return Response.json({ invoice });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 502 });
  }
}
