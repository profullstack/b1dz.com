/**
 * advis0r.com research, our sister site: a scored stock report (overall score,
 * confidence, technical score, AI thesis, catalysts, risks, sources) and a
 * technical-only crypto report. Public and keyless. Parsing is shared with the
 * equities trader through @b1dz/advis0r-client; fetching goes through the
 * research Http (cache, timeouts, Data status health).
 */
import {
  ADVIS0R_SOURCE,
  cryptoApiUrl,
  parseCryptoReport,
  parseTickerReport,
  tickerApiUrl,
  type Advis0rCryptoReport,
  type Advis0rTickerReport,
} from '@b1dz/advis0r-client';
import { SourceError, type Ctx } from '../types.js';

export const ADVIS0R = ADVIS0R_SOURCE;
const TTL_S = 1800;

async function get(ctx: Ctx, url: string, what: string): Promise<unknown> {
  try {
    return await ctx.http.json<unknown>(url, { source: ADVIS0R, ttl: TTL_S, timeoutMs: 8_000 });
  } catch (e) {
    // advis0r answers 400/404 with { error } for a ticker or pair it does not know.
    if (e instanceof SourceError && (e.status === 400 || e.status === 404)) throw new SourceError(ADVIS0R, `no report for ${what}`, e.status);
    throw e;
  }
}

export async function advis0rTicker(ctx: Ctx, symbol: string): Promise<Advis0rTickerReport> {
  const report = parseTickerReport(await get(ctx, tickerApiUrl(symbol), symbol));
  if (!report) throw new SourceError(ADVIS0R, `no usable report for ${symbol}`);
  return report;
}

export async function advis0rCrypto(ctx: Ctx, pair: string): Promise<Advis0rCryptoReport> {
  const report = parseCryptoReport(await get(ctx, cryptoApiUrl(pair), pair));
  if (!report) throw new SourceError(ADVIS0R, `no usable report for ${pair}`);
  return report;
}
