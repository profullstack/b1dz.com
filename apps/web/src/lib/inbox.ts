/**
 * The b1dz inbox (server only): @profullstack/messages on Supabase.
 *
 * Product announcements are broadcasts declared here and written with a key,
 * so they are created once and later edits update them in place without
 * losing anyone's read state. A user who already has what an announcement
 * sells never sees it (hideKeysFor).
 *
 * Tables: supabase/migrations/20261204120000_pf_messages.sql. Until that is
 * applied the API answers an empty inbox instead of failing.
 */
import { PLUGIN_CATALOG } from '@b1dz/core';
import { createInbox, inboxHandler, type Inbox, type MessageInput } from '@profullstack/messages';
import { supabaseStore } from '@profullstack/messages/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ADVISOR_PLUGIN_ID, installIsPaid, readInstall } from './advisor';

export const ADVISOR_LAUNCH_KEY = 'advisor-finance-launch';

/** Announcements every account gets. Add one here; it appears on the next request. */
export function announcements(): (MessageInput & { key: string })[] {
  const advisor = PLUGIN_CATALOG.find((e) => e.manifest.id === ADVISOR_PLUGIN_ID);
  const price = advisor?.pricing.model === 'subscription' ? advisor.pricing.usdPerMonth : null;
  if (!advisor || price == null || advisor.status === 'coming-soon') return [];
  return [
    {
      key: ADVISOR_LAUNCH_KEY,
      kind: 'promo',
      title: 'New: Agentic Advisor: Finance',
      body: `Runway, cash flow, P&L, spend and forecast answers from your own figures or your b1dz account. $${price} a month.`,
      href: '/advisor',
      cta: 'See the advisor',
      createdAt: '2026-12-04T00:00:00Z',
      expiresAt: '2027-02-01T00:00:00Z',
    },
  ];
}

/** Announcement keys this user should not see because they already have the thing. */
export async function hideKeysFor(db: Pick<SupabaseClient, 'from'>, userId: string, now = Date.now()): Promise<string[]> {
  const install = await readInstall(db, userId).catch(() => null);
  return installIsPaid(install, now) ? [ADVISOR_LAUNCH_KEY] : [];
}

let seeded: Promise<void> | undefined;
/** Write the announcements once per process. A failure is retried on the next request. */
export function seedAnnouncements(inbox: Inbox): Promise<void> {
  seeded ??= Promise.all(announcements().map((a) => inbox.broadcast(a)))
    .then(() => undefined)
    .catch((e) => {
      seeded = undefined;
      throw e;
    });
  return seeded;
}

export function b1dzInbox(admin: SupabaseClient): Inbox {
  return createInbox({ store: supabaseStore(admin) });
}

const EMPTY = { messages: [], unread: 0, signedIn: true };

/** GET and POST /api/messages. */
export function messagesRoute(admin: SupabaseClient, getUserId: (req: Request) => Promise<string | null>) {
  const inbox = b1dzInbox(admin);
  const handle = inboxHandler(inbox, { getUserId, hideKeys: (userId) => hideKeysFor(admin, userId) });
  return async (req: Request): Promise<Response> => {
    // Signed out is 401 whatever state the tables are in.
    if (!(await getUserId(req))) return Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'cache-control': 'no-store' } });
    try {
      if (req.method === 'GET') await seedAnnouncements(inbox);
      return await handle(req);
    } catch (e) {
      // Most likely the tables are not there yet. The bell just stays empty.
      console.error('[inbox]', (e as Error).message);
      return Response.json(req.method === 'GET' ? EMPTY : { error: 'inbox unavailable' }, { status: req.method === 'GET' ? 200 : 503, headers: { 'cache-control': 'no-store' } });
    }
  };
}
