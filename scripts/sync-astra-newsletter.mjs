import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const { PIT_ADMIN_TOKEN, ASTRA_NEWSLETTER_HASH_KEY, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, ASTRA_MYNA_DIR, ASTRA_MYNA_DATABASE_URL } = process.env;

async function json(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${new URL(url).hostname} returned HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

async function sync() {
  if (!PIT_ADMIN_TOKEN || !ASTRA_NEWSLETTER_HASH_KEY || !NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SECRET_KEY || !ASTRA_MYNA_DIR) {
    throw new Error('Missing newsletter sync configuration');
  }
  const syncedAt = new Date().toISOString();
  const [b1dz, profullstack, cloud, newsletters, contacts] = await Promise.all([
    json('https://pit.world/api/admin/subscribers.json?site=b1dz.com', PIT_ADMIN_TOKEN),
    json('https://pit.world/api/admin/subscribers.json?site=profullstack.com', PIT_ADMIN_TOKEN),
    ...['cloud.json', 'newsletters.json', 'contacts.json'].map(async (name) =>
      JSON.parse(await readFile(join(ASTRA_MYNA_DIR, name), 'utf8'))),
  ]);
  if (!Array.isArray(b1dz.subscribers) || !Array.isArray(profullstack.subscribers)) throw new Error('Pit did not return a confirmed subscriber list');
  if (!newsletters.inbox?.id || !newsletters.tokens || !Array.isArray(contacts.contacts)) {
    throw new Error('Missing Myna suppression data');
  }

  let changes;
  if (ASTRA_MYNA_DATABASE_URL) {
    // Run from the Myna operator host with its read-only newsletter connection.
    const { SQL } = await import('bun');
    const sql = new SQL(ASTRA_MYNA_DATABASE_URL);
    try {
      changes = await sql`select token, at, state from public.newsletter_unsubscribes
        where inbox_id = ${newsletters.inbox.id}`;
    } finally {
      await sql.close();
    }
  } else {
    const endpoint = new URL(`${newsletters.inbox.server.replace(/\/$/, '')}/v1/newsletter/unsubscribes`);
    if (!cloud.token || endpoint.origin !== 'https://mynaposter.com') throw new Error('Missing Myna newsletter session');
    const remote = await json(endpoint, cloud.token);
    if (!remote.ok || !Array.isArray(remote.unsubscribes) || remote.unsubscribes.length >= 5000) {
      throw new Error('Myna did not return a complete unsubscribe list');
    }
    changes = remote.unsubscribes;
  }
  const byToken = new Map(changes.map((entry) => [entry.token, { ...entry, at: new Date(entry.at).toISOString() }]));
  const suppressed = new Set();
  for (const contact of contacts.contacts) {
    if (!contact.email) continue;
    const local = newsletters.optChanges?.[contact.id];
    const change = byToken.get(newsletters.tokens[contact.id]);
    const latest = change && (!local || change.at >= local.at) ? change : local;
    if (latest?.state === 'unsubscribed' || (contact.optedOut && latest?.state !== 'resubscribed')) {
      suppressed.add(contact.email.toLowerCase().trim());
    }
  }

  const memberHashes = {};
  for (const subscriber of [...b1dz.subscribers, ...profullstack.subscribers]) {
    if (typeof subscriber.email !== 'string') throw new Error('Invalid Pit subscriber record');
    const email = subscriber.email.toLowerCase().trim();
    if (!suppressed.has(email)) memberHashes[createHmac('sha256', ASTRA_NEWSLETTER_HASH_KEY).update(email).digest('hex')] = true;
  }

  if (!process.argv.includes('--check')) {
    const access = new URL('/rest/v1/astra_newsletter_snapshot', NEXT_PUBLIC_SUPABASE_URL);
    await json(access, SUPABASE_SECRET_KEY, {
      method: 'POST',
      headers: { apikey: SUPABASE_SECRET_KEY, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: true, synced_at: syncedAt, member_hashes: memberHashes }),
    });
  }
  console.log(`Astra newsletter: ${Object.keys(memberHashes).length} eligible Profullstack subscriptions checked.`);
}

sync().catch((error) => { console.error(error.message); process.exitCode = 1; });
