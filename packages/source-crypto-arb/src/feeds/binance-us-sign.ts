/**
 * Request signing for Binance.US, for both key types the exchange issues:
 *
 *  - System generated (HMAC): the secret Binance shows once. Hex HMAC-SHA256.
 *  - Self generated (Ed25519): we hold the private key and Binance only has the
 *    public half. Base64 signature, percent-encoded for the query string.
 *
 * BINANCE_US_API_SECRET holds either one. An Ed25519 key is a PKCS#8 PEM, or
 * just its base64 body on one line (settings fields are single-line).
 */
import { createHmac, createPrivateKey, sign as cryptoSign, type KeyObject } from 'node:crypto';

/** Base64 of the fixed PKCS#8 header every Ed25519 private key starts with. */
const ED25519_PKCS8_BASE64 = 'MC4CAQAwBQYDK2VwBCIE';

export function parseBinanceEd25519Key(secret: string): KeyObject | null {
  const body = secret
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  if (!body.startsWith(ED25519_PKCS8_BASE64)) return null;
  const key = createPrivateKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'pkcs8' });
  return key.asymmetricKeyType === 'ed25519' ? key : null;
}

/** Signature ready to append as `&signature=`. */
export function signBinanceQuery(queryString: string, secret: string): string {
  const ed = parseBinanceEd25519Key(secret);
  if (ed) return encodeURIComponent(cryptoSign(null, Buffer.from(queryString), ed).toString('base64'));
  return createHmac('sha256', secret).update(queryString).digest('hex');
}
