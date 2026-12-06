import { describe, expect, it, vi } from 'vitest';
import { createInbox, inboxHandler, memoryStore } from '@profullstack/messages';
import { ADVISOR_LAUNCH_KEY, announcements, hideKeysFor, messagesRoute } from './inbox';

const NOW = Date.parse('2026-12-04T12:00:00Z');

/** A database whose advisor install row is `row`; every other read fails like a missing table. */
function db(row: { status: string; paid_until: string | null } | null) {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'or', 'order', 'limit', 'in']) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: row, error: null });
  chain.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'relation "pf_messages" does not exist' } }).then(ok);
  return { from: () => chain } as never;
}

describe('announcements', () => {
  it('announces the advisor with its catalog price and a link to its page', () => {
    const [a] = announcements();
    expect(a).toMatchObject({ key: ADVISOR_LAUNCH_KEY, kind: 'promo', href: '/advisor' });
    expect(a.body).toContain('$15 a month');
    expect(Date.parse(String(a.expiresAt))).toBeGreaterThan(NOW);
  });
});

describe('hideKeysFor', () => {
  it('hides the advisor announcement from someone who already pays for it', async () => {
    const paid = { status: 'active', paid_until: new Date(NOW + 86_400_000).toISOString() };
    expect(await hideKeysFor(db(paid), 'u1', NOW)).toEqual([ADVISOR_LAUNCH_KEY]);
  });

  it('keeps showing it to everyone else, including a lapsed subscriber', async () => {
    expect(await hideKeysFor(db(null), 'u1', NOW)).toEqual([]);
    expect(await hideKeysFor(db({ status: 'active', paid_until: new Date(NOW - 1).toISOString() }), 'u1', NOW)).toEqual([]);
  });
});

describe('the announcement in a real inbox', () => {
  it('reaches a signed-in user as one unread promo and stays gone once dismissed', async () => {
    const inbox = createInbox({ store: memoryStore(), now: () => NOW });
    for (const a of announcements()) await inbox.broadcast(a);
    for (const a of announcements()) await inbox.broadcast(a); // seeding twice changes nothing
    const handle = inboxHandler(inbox, { getUserId: () => 'u1' });
    const first = await (await handle(new Request('https://b1dz.test/api/messages'))).json();
    expect(first.unread).toBe(1);
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]).toMatchObject({ title: 'New: Agentic Advisor: Finance', cta: 'See the advisor', broadcast: true });
    await handle(new Request('https://b1dz.test/api/messages', { method: 'POST', body: JSON.stringify({ action: 'dismiss', id: first.messages[0].id }) }));
    expect((await (await handle(new Request('https://b1dz.test/api/messages'))).json()).messages).toHaveLength(0);
  });
});

describe('messagesRoute before the tables exist', () => {
  it('answers an empty inbox to GET and 503 to POST instead of throwing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const route = messagesRoute(db(null), async () => 'u1');
    const get = await route(new Request('https://b1dz.test/api/messages'));
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ messages: [], unread: 0, signedIn: true });
    const post = await route(new Request('https://b1dz.test/api/messages', { method: 'POST', body: JSON.stringify({ action: 'read_all' }) }));
    expect(post.status).toBe(503);
  });
});
