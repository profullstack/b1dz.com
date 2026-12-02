/**
 * @b1dz/advis0r-client — keyless client for advis0r.com research, our sister
 * site's stock and crypto reports.
 *
 *   GET /api/ticker?symbol=WCC            -> stock report (score, confidence, AI thesis, sources)
 *   GET /api/crypto/report?symbol=BTC/USD -> crypto technical report (technical only)
 *
 * An unknown ticker or pair answers 400/404 with `{ error }`.
 *
 * The parsers are pure and shared with the research cards. The client adds an
 * 8 s timeout, an in-memory TTL cache (30 min by default) and in-flight
 * de-duplication, and it NEVER throws: every failure (network, timeout, HTTP
 * error, bad JSON, unexpected shape) comes back as null, so a trader can treat
 * "no report" as neutral without a try/catch.
 */

export const ADVIS0R_BASE = 'https://advis0r.pwa.pit.world';
export const ADVIS0R_SOURCE = 'advis0r.com';
const DAY_MS = 86_400_000;

export interface Advis0rSource {
  url: string;
  title: string;
  publisher: string;
  /** As advis0r gives it: YYYY-MM-DD or an ISO datetime; '' when missing. */
  publishedAt: string;
}

export interface Advis0rAnalysis {
  /** Who wrote it: an AI provider/model, or 'advis0r' for the deterministic offline read. */
  provider: string;
  model: string;
  thesis: string;
  catalysts: string[];
  risks: string[];
}

export interface Advis0rTickerReport {
  symbol: string;
  companyName: string;
  lastPrice: number | null;
  priceTimestamp: string | null;
  delayed: boolean;
  /** 0..100 */
  overallScore: number;
  /** 0..100 */
  confidence: number;
  /** 0..100, or null when advis0r has no technical score. */
  technicalScore: number | null;
  classification: string;
  analysis: Advis0rAnalysis | null;
  /** Newest first. */
  sources: Advis0rSource[];
  /** ISO datetime the report was generated; null when missing. */
  reportGeneratedAt: string | null;
  disclaimer: string;
}

export interface Advis0rCryptoReport {
  symbol: string;
  name: string;
  lastPrice: number | null;
  changePct: number | null;
  /** 0..100 technical score. */
  technicalScore: number | null;
  breakdown: Record<string, number>;
  rsi14: number | null;
  trend: string;
  sma: Record<string, number>;
  caveats: string[];
  generatedAt: string | null;
  disclaimer: string;
}

// ---------------------------------------------------------------- parsing

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function strings(v: unknown, max = 20): string[] {
  return (Array.isArray(v) ? v : []).filter((s): s is string => typeof s === 'string' && s.trim() !== '').slice(0, max);
}

function numbers(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(rec(v))) {
    const n = num(x);
    if (n !== null) out[k] = n;
  }
  return out;
}

/** advis0r passes some HTML entities through in quotes ("Wesco&#x27;s"). */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAnalysis(ai: Record<string, unknown>, fallback: Record<string, unknown>): Advis0rAnalysis | null {
  const fromAi = rec(ai.analysis);
  const a = str(fromAi.thesis) ? fromAi : fallback;
  const thesis = str(a.thesis).trim();
  if (!thesis) return null;
  const isAi = a === fromAi;
  return {
    provider: isAi ? str(ai.provider) || 'ai' : 'advis0r',
    model: isAi ? str(ai.model) : 'deterministic',
    thesis: decodeEntities(thesis),
    catalysts: strings(a.catalystSummary).map(decodeEntities),
    risks: strings(a.riskSummary).map(decodeEntities),
  };
}

function sourceTime(s: Advis0rSource): number {
  const t = Date.parse(s.publishedAt);
  return Number.isNaN(t) ? 0 : t;
}

/** `/api/ticker` body -> report, or null for an error body or one without a usable score. */
export function parseTickerReport(body: unknown): Advis0rTickerReport | null {
  const o = rec(body);
  if (o.error !== undefined) return null;
  const symbol = str(o.ticker).trim().toUpperCase();
  const overallScore = num(o.overallScore);
  const confidence = num(o.confidence);
  if (!symbol || overallScore === null || confidence === null) return null;
  const sources: Advis0rSource[] = [];
  for (const raw of Array.isArray(o.sources) ? o.sources : []) {
    const s = rec(raw);
    const url = str(s.url);
    if (!/^https?:\/\//i.test(url)) continue;
    sources.push({ url, title: decodeEntities(str(s.title).trim() || url), publisher: str(s.publisher), publishedAt: str(s.publishedAt) });
  }
  sources.sort((a, b) => sourceTime(b) - sourceTime(a));
  return {
    symbol,
    companyName: str(o.companyName),
    lastPrice: num(o.lastPrice),
    priceTimestamp: str(o.priceTimestamp) || null,
    delayed: o.delayed === true,
    overallScore: clamp(overallScore, 0, 100),
    confidence: clamp(confidence, 0, 100),
    technicalScore: num(rec(o.technicalScore).score),
    classification: str(o.classification),
    analysis: parseAnalysis(rec(o.aiAnalysis), rec(o.analysis)),
    sources,
    reportGeneratedAt: str(o.reportGeneratedAt) || null,
    disclaimer: str(o.disclaimer).trim(),
  };
}

/** `/api/crypto/report` body -> report, or null for an error body. */
export function parseCryptoReport(body: unknown): Advis0rCryptoReport | null {
  const o = rec(body);
  if (o.error !== undefined) return null;
  const symbol = str(o.symbol).trim().toUpperCase();
  if (!symbol) return null;
  const snap = rec(o.snapshot);
  const tech = rec(o.technical);
  const ts = rec(o.technicalScore);
  return {
    symbol,
    name: str(o.name),
    lastPrice: num(rec(snap.latestTrade).price) ?? num(tech.lastClose),
    changePct: num(rec(snap.change).percent),
    technicalScore: num(ts.score),
    breakdown: numbers(ts.breakdown),
    rsi14: num(tech.rsi14),
    trend: str(tech.trend),
    sma: numbers(tech.sma),
    caveats: strings(o.caveats),
    generatedAt: str(o.generatedAt) || null,
    disclaimer: str(o.disclaimer).trim(),
  };
}

// ---------------------------------------------------------------- helpers

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Days since the report was generated, or null when the time is missing or unreadable. */
export function reportAgeDays(report: Pick<Advis0rTickerReport, 'reportGeneratedAt'>, now: number = Date.now()): number | null {
  const t = Date.parse(report.reportGeneratedAt ?? '');
  if (Number.isNaN(t)) return null;
  return Math.max(0, (now - t) / DAY_MS);
}

/** A U.S. ticker as advis0r spells it (BRK.B, BRK-B, brk/b -> BRK.B). */
export function advis0rTicker(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/[-/]/g, '.');
}

/** "btc", "BTC-USD", "eth/usdt", "XBT" -> "BTC/USD" style pair advis0r prices. */
export function advis0rPair(input: string): string {
  let s = input.trim().toUpperCase();
  const [base0, quote0] = s.split(/[-/_:\s]+/);
  let base = base0 ?? '';
  let quote = quote0 ?? '';
  if (!quote) {
    const m = /^([A-Z0-9]{2,10}?)(USDT|USDC|USD)$/.exec(base);
    if (m && base.length > 4) [base, quote] = [m[1], m[2]];
  }
  if (base === 'XBT') base = 'BTC';
  s = base.replace(/[^A-Z0-9]/g, '');
  return `${s}/${(quote || 'USD').replace(/[^A-Z0-9]/g, '')}`;
}

export function tickerApiUrl(symbol: string, base = ADVIS0R_BASE): string {
  return `${base}/api/ticker?symbol=${encodeURIComponent(advis0rTicker(symbol))}`;
}

export function cryptoApiUrl(pair: string, base = ADVIS0R_BASE): string {
  return `${base}/api/crypto/report?symbol=${encodeURIComponent(advis0rPair(pair))}`;
}

/** The human page for a stock on advis0r. */
export function stockPageUrl(symbol: string, base = ADVIS0R_BASE): string {
  return `${base}/stocks/${encodeURIComponent(advis0rTicker(symbol))}`;
}

/** The human page for a crypto pair on advis0r (BTC/USD -> /crypto/BTC-USD). */
export function cryptoPageUrl(pair: string, base = ADVIS0R_BASE): string {
  return `${base}/crypto/${encodeURIComponent(advis0rPair(pair).replace('/', '-'))}`;
}

// ---------------------------------------------------------------- client

export interface Advis0rClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Cache lifetime for a report. Default 30 min. */
  ttlMs?: number;
  /** Cache lifetime for a failure, so a dead endpoint is not hit every tick. Default min(ttl, 5 min). */
  failureTtlMs?: number;
  /** Per-request timeout. Default 8 s. */
  timeoutMs?: number;
  now?: () => number;
  /** Called with a one-line reason when a request fails (logging); never required. */
  onError?: (message: string) => void;
}

export interface Advis0rClient {
  ticker(symbol: string): Promise<Advis0rTickerReport | null>;
  crypto(pair: string): Promise<Advis0rCryptoReport | null>;
  clear(): void;
}

interface Entry<T> {
  at: number;
  ttl: number;
  value: T | null;
}

export function createAdvis0rClient(opts: Advis0rClientOptions = {}): Advis0rClient {
  const fetchImpl = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = (opts.baseUrl ?? ADVIS0R_BASE).replace(/\/+$/, '');
  const ttl = opts.ttlMs ?? 30 * 60_000;
  const failTtl = opts.failureTtlMs ?? Math.min(ttl, 5 * 60_000);
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, Entry<unknown>>();
  const inflight = new Map<string, Promise<unknown>>();

  async function load<T>(url: string, parse: (b: unknown) => T | null): Promise<T | null> {
    const hit = cache.get(url) as Entry<T> | undefined;
    if (hit && now() - hit.at < hit.ttl) return hit.value;
    const running = inflight.get(url) as Promise<T | null> | undefined;
    if (running) return running;
    const p = (async (): Promise<T | null> => {
      let value: T | null = null;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { signal: ctl.signal, headers: { accept: 'application/json', 'user-agent': 'b1dz (+https://b1dz.com)' } });
        if (res.ok) {
          value = parse(await res.json());
          if (value === null) opts.onError?.(`advis0r: unusable body from ${url}`);
        } else {
          opts.onError?.(`advis0r: HTTP ${res.status} from ${url}`);
        }
      } catch (e) {
        opts.onError?.(`advis0r: ${ctl.signal.aborted ? `timeout after ${timeoutMs} ms` : (e as Error)?.message ?? String(e)} (${url})`);
        value = null;
      } finally {
        clearTimeout(timer);
      }
      cache.set(url, { at: now(), ttl: value === null ? failTtl : ttl, value });
      if (cache.size > 500) cache.delete(cache.keys().next().value as string);
      return value;
    })();
    inflight.set(url, p);
    try {
      return await p;
    } catch {
      return null; // unreachable in practice; belt and braces for the never-throws promise
    } finally {
      inflight.delete(url);
    }
  }

  return {
    ticker(symbol) {
      if (!symbol || !symbol.trim()) return Promise.resolve(null);
      return load(tickerApiUrl(symbol, base), parseTickerReport);
    },
    crypto(pair) {
      if (!pair || !pair.trim()) return Promise.resolve(null);
      return load(cryptoApiUrl(pair, base), parseCryptoReport);
    },
    clear() {
      cache.clear();
    },
  };
}
