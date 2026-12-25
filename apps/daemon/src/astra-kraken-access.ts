import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sealSecrets, unsealSecrets, type CipherBlob } from '@b1dz/core/sealed-secrets';
import type { KrakenCredentials } from '@b1dz/source-crypto-arb';

export interface KrakenAccess {
  request_id: string;
  cipher: CipherBlob | null;
}

let client: SupabaseClient | undefined;

function db() {
  client ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

function wrappingKey() {
  const value = process.env.ASTRA_KRAKEN_WRAP_KEY ?? '';
  if (!/^[a-f0-9]{64}$/i.test(value)) return null;
  return Buffer.from(value, 'hex');
}

const scope = (userId: string) => `astra-kraken:${userId}`;

export async function getKrakenAccess(userId: string): Promise<KrakenAccess | null> {
  const { data, error } = await db().from('astra_kraken_access').select('request_id,cipher').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data as KrakenAccess | null;
}

export async function readRememberedKraken(userId: string, access: KrakenAccess): Promise<KrakenCredentials | null> {
  if (!access.cipher) return null;
  const key = wrappingKey();
  if (!key) throw new Error('Astra Kraken encryption is unavailable');
  try {
    const { apiKey, apiSecret } = await unsealSecrets(key, access.cipher, scope(userId));
    if (!apiKey || !apiSecret) throw new Error('Astra Kraken credential is incomplete');
    return { key: apiKey, secret: apiSecret };
  } finally {
    key.fill(0);
  }
}

/** Drop the stored copy but keep the grant, so a newer key can be saved. */
export async function forgetRememberedKraken(userId: string, access: KrakenAccess): Promise<void> {
  const { error } = await db().from('astra_kraken_access').update({ cipher: null })
    .eq('user_id', userId).eq('request_id', access.request_id);
  if (error) throw error;
}

export async function saveRememberedKraken(userId: string, access: KrakenAccess, credentials: KrakenCredentials): Promise<boolean> {
  const key = wrappingKey();
  if (!key) return false;
  try {
    const cipher = await sealSecrets(key, { apiKey: credentials.key, apiSecret: credentials.secret }, scope(userId));
    // An in-flight check must never recreate a grant the account has removed.
    const { error, data } = await db().from('astra_kraken_access').update({ cipher, saved_at: new Date().toISOString() })
      .eq('user_id', userId).eq('request_id', access.request_id).is('cipher', null).select('request_id').maybeSingle();
    if (error) throw error;
    return !!data;
  } finally {
    key.fill(0);
  }
}
