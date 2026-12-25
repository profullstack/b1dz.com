import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseBinanceEd25519Key, signBinanceQuery } from './binance-us-sign.js';

const qs = 'symbol=BTCUSD&timestamp=1700000000000';

describe('signBinanceQuery', () => {
  it('keeps hex HMAC-SHA256 for system generated secrets', () => {
    const secret = 'a'.repeat(64);
    expect(parseBinanceEd25519Key(secret)).toBeNull();
    expect(signBinanceQuery(qs, secret)).toBe(createHmac('sha256', secret).update(qs).digest('hex'));
  });

  it('signs with Ed25519 from a PEM, an escaped PEM or the one-line body', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const body = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    for (const secret of [pem, pem.replace(/\n/g, '\\n'), body, ` ${body}\n`]) {
      const signature = signBinanceQuery(qs, secret);
      expect(signature).not.toMatch(/[+/=]/);
      expect(verify(null, Buffer.from(qs), publicKey, Buffer.from(decodeURIComponent(signature), 'base64'))).toBe(true);
    }
  });
});
