/**
 * Pure logic for the ticker chip and its hover card: what counts as a ticker,
 * which research cards feed the card, how their blocks are read, where the
 * card sits on screen. No React and no DOM here, so all of it is unit tested.
 */
import { isOrderSymbol, normalizeWatchSymbol } from '@b1dz/core/terminal';

export type TickerKind = 'equity' | 'crypto';

export interface TickerRef {
  /** As the research cards take it: NVDA, BRK.B, BTC-USD. */
  symbol: string;
  kind: TickerKind;
}

const CRYPTO_PAIR = /^([A-Z0-9]{2,10})[-/](USD|USDT|USDC|EUR|GBP|BTC|ETH)$/;
const COIN = /^[A-Z0-9]{2,10}$/;

/**
 * A ticker from a table cell, a watchlist row or a console pair.
 * `crypto` says the text comes from a crypto surface, where a bare BTC is the
 * coin (charted as BTC-USD) and not the ETF that shares the letters.
 */
export function resolveTicker(raw: unknown, hint?: { crypto?: boolean }): TickerRef | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase();
  if (!s || s.length > 20) return null;
  const pair = CRYPTO_PAIR.exec(s);
  if (pair) return { symbol: `${pair[1]}-${pair[2]}`, kind: 'crypto' };
  if (hint?.crypto) return COIN.test(s) ? { symbol: `${s}-USD`, kind: 'crypto' } : null;
  const symbol = normalizeWatchSymbol(s);
  // A lone digit run is a count or a year, never a ticker.
  if (!symbol || /^\d+$/.test(symbol)) return null;
  return { symbol, kind: 'equity' };
}

/** Table columns whose cells are tickers. */
export function isTickerColumn(key: string): boolean {
  const k = key.toLowerCase();
  return k === 'symbol' || k === 'ticker';
}

/** Can the order tab send this to a broker (US stock or ETF)? */
export function canOrder(t: TickerRef): boolean {
  return t.kind === 'equity' && isOrderSymbol(t.symbol);
}

export interface CardCall {
  id: string;
  params: Record<string, string>;
}

/** The two research cards behind the hover card. */
export function tickerCards(t: TickerRef): { chart: CardCall; news: CardCall } {
  return {
    chart: { id: 'equities.price-history', params: { symbol: t.symbol, range: '1Y' } },
    news: t.kind === 'crypto' ? { id: 'crypto.news-search', params: { symbol: t.symbol } } : { id: 'equities.news', params: { symbol: t.symbol } },
  };
}

/** Where "open" takes the user: the company or coin dashboard in the terminal. */
export function terminalHref(t: TickerRef): string {
  const q = new URLSearchParams({ d: t.kind === 'crypto' ? 'crypto' : 'company', t: t.kind === 'crypto' ? 'spot' : 'overview', symbol: t.symbol });
  return `/terminal?${q.toString()}`;
}

// ---- reading card blocks ---------------------------------------------------

interface AnyBlock {
  kind: string;
  series?: { name: string; points: [number, number][] }[];
  items?: { label: string; value: unknown }[];
  rows?: Record<string, unknown>[];
}

export interface YearChart {
  points: [number, number][];
  last: number | null;
  /** Percent return over the period. */
  change: number | null;
  high: number | null;
  low: number | null;
}

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The price series and headline numbers from a price-history card. */
export function chartFrom(blocks: AnyBlock[] | undefined): YearChart | null {
  const chart = (blocks ?? []).find((b) => b.kind === 'chart' && b.series?.[0]?.points?.length);
  if (!chart) return null;
  const points = chart.series![0].points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
  if (points.length < 2) return null;
  const first = points[0][1];
  const last = points[points.length - 1][1];
  const stats = (blocks ?? []).find((b) => b.kind === 'stats')?.items ?? [];
  const stat = (label: string) => finite(stats.find((i) => i.label.toLowerCase().startsWith(label))?.value);
  return {
    points,
    last,
    change: first ? ((last - first) / Math.abs(first)) * 100 : null,
    high: stat('period high') ?? Math.max(...points.map((p) => p[1])),
    low: stat('period low') ?? Math.min(...points.map((p) => p[1])),
  };
}

export interface Headline {
  /** Epoch ms, or null when the publisher gave no date. */
  t: number | null;
  title: string;
  publisher: string;
  url: string | null;
}

function pick(row: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
  return null;
}

/** Headlines from a news card table. Only http(s) links are kept. */
export function newsFrom(blocks: AnyBlock[] | undefined, max = 8): Headline[] {
  const out: Headline[] = [];
  for (const b of blocks ?? []) {
    if (b.kind !== 'table') continue;
    for (const row of b.rows ?? []) {
      const title = pick(row, ['title', 'headline']);
      if (typeof title !== 'string' || !title.trim()) continue;
      const when = pick(row, ['date', 'time', 'published']);
      const t = typeof when === 'number' ? when : typeof when === 'string' ? Date.parse(when) : Number.NaN;
      const url = pick(row, ['url', 'link']);
      const publisher = pick(row, ['publisher', 'source']);
      out.push({
        t: Number.isFinite(t) ? t : null,
        title: title.trim(),
        publisher: typeof publisher === 'string' ? publisher : '',
        url: typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null,
      });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** "3h", "2d", "5w": how long ago a headline ran. */
export function ago(t: number | null, now: number): string {
  if (t === null) return '';
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 60) return `${Math.max(1, min)}m`;
  if (min < 48 * 60) return `${Math.round(min / 60)}h`;
  const days = Math.round(min / 1440);
  return days < 14 ? `${days}d` : `${Math.round(days / 7)}w`;
}

// ---- placement -------------------------------------------------------------

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Top-left corner for the card: below the chip when it fits, above when it
 * does not, and always inside the viewport with `margin` to spare.
 */
export function placeCard(anchor: Box, card: { width: number; height: number }, viewport: { width: number; height: number }, gap = 6, margin = 8): { left: number; top: number; side: 'below' | 'above' } {
  const below = viewport.height - (anchor.top + anchor.height) - gap - margin;
  const above = anchor.top - gap - margin;
  const side = below >= card.height || below >= above ? 'below' : 'above';
  const wantTop = side === 'below' ? anchor.top + anchor.height + gap : anchor.top - gap - card.height;
  const maxTop = Math.max(margin, viewport.height - card.height - margin);
  const maxLeft = Math.max(margin, viewport.width - card.width - margin);
  return {
    left: Math.round(Math.min(Math.max(anchor.left, margin), maxLeft)),
    top: Math.round(Math.min(Math.max(wantTop, margin), maxTop)),
    side,
  };
}

// ---- tickers inside prose ---------------------------------------------------

export type Segment = { text: string; ticker?: TickerRef };

/**
 * Split prose into text and ticker chips. A cashtag ($NVDA) is always a
 * ticker; a bare word is one only when it is in `known` (the symbols already
 * on screen), so ordinary capitals such as CEO or GDP stay text.
 */
export function splitTickers(text: string, known: Iterable<string> = []): Segment[] {
  const set = new Set([...known].map((k) => k.toUpperCase()));
  const out: Segment[] = [];
  const re = /\$([A-Za-z][A-Za-z0-9.]{0,6}(?:-[A-Za-z]{2,4})?)\b|\b([A-Z][A-Z0-9]{0,9}(?:[.-][A-Z]{1,4})?)\b/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const cash = m[1];
    const word = m[2];
    if (!cash && !set.has(word)) continue;
    const ticker = resolveTicker(cash ?? word);
    if (!ticker) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], ticker });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
