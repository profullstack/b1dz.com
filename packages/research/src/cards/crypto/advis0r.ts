/**
 * Crypto: Coin > Technicals: the advis0r.com technical report for a pair.
 * Technical only (advis0r has no fundamentals for crypto); research display
 * only, it does not feed the crypto trader.
 */
import { advis0rPair, cryptoPageUrl, type Advis0rCryptoReport } from '@b1dz/advis0r-client';
import { ADVIS0R, advis0rCrypto } from '../../lib/advis0r.js';
import type { Block, CardDef, CardResult, Row } from '../../types.js';
import { SYMBOL_PARAM } from './util.js';

const LABELS: Record<string, string> = {
  movingAverages: 'Moving averages',
  relativeVolume: 'Relative volume',
  momentum: 'Momentum',
  breakout: 'Breakout',
  trend: 'Trend',
  volatility: 'Volatility',
  liquidity: 'Liquidity',
};

/** Report -> card blocks. Exported for tests. */
export function advis0rCryptoCardResult(r: Advis0rCryptoReport): CardResult {
  const blocks: Block[] = [
    {
      kind: 'stats',
      title: r.name ? `${r.symbol} · ${r.name}` : r.symbol,
      items: [
        { label: 'Technical score', value: r.technicalScore, format: 'num', digits: 1 },
        { label: 'Last price', value: r.lastPrice, format: 'usd' },
        { label: 'Change', value: r.changePct, format: 'signedPct' },
        { label: 'RSI 14', value: r.rsi14, format: 'num', digits: 1 },
        { label: 'Trend', value: r.trend || null },
        ...['20', '50', '200'].filter((k) => r.sma[k] !== undefined).map((k) => ({ label: `SMA ${k}`, value: r.sma[k], format: 'usd' as const })),
      ],
    },
  ];
  const parts = Object.entries(r.breakdown);
  if (parts.length) {
    blocks.push({
      kind: 'table',
      title: 'Score breakdown',
      columns: [
        { key: 'part', label: 'Component' },
        { key: 'points', label: 'Points', format: 'num', digits: 2 },
      ],
      rows: parts.map(([k, v]): Row => ({ part: LABELS[k] ?? k, points: v })),
    });
  }
  const page = cryptoPageUrl(r.symbol);
  blocks.push({ kind: 'text', title: 'Full report', text: page });
  const notes = [...r.caveats];
  if (r.disclaimer) notes.push(r.disclaimer.replace(/\s+/g, ' '));
  return { blocks, sourceUrl: page, asOf: r.generatedAt ?? undefined, notes };
}

const technical: CardDef = {
  id: 'crypto.advis0r',
  title: 'advis0r technical report',
  source: ADVIS0R,
  description: 'advis0r.com technical score for a crypto pair: score breakdown, RSI, trend and moving averages.',
  params: [SYMBOL_PARAM],
  async run(ctx, params) {
    return advis0rCryptoCardResult(await advis0rCrypto(ctx, advis0rPair(params.symbol || 'BTC-USD')));
  },
};

export const advis0rCryptoCards: CardDef[] = [technical];
