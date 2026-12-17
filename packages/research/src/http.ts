/**
 * HTTP for research cards: TTL cache, in-flight de-duplication, a polite
 * per-host queue, timeouts, and per-source health for the Data status card.
 * A host that rate limits us (HTTP 429) or keeps timing out is left alone for
 * a growing cool-down, and a URL that just failed is not asked again for a
 * few seconds, so a refusing provider is never hammered by page loads and
 * hover cards. No dependencies; uses the global fetch.
 */
import { SourceError } from './types.js';

export interface RequestOptions {
  /** Source label for health tracking and error messages, e.g. "SEC". */
  source: string;
  /** Cache lifetime in seconds. Default 300. 0 disables caching. */
  ttl?: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
  method?: 'GET' | 'POST';
  /** JSON body for POST. */
  body?: unknown;
}

export interface SourceHealth {
  source: string;
  ok: number;
  failed: number;
  lastOkAt?: string;
  lastError?: string;
  lastErrorAt?: string;
}

export interface HttpOptions {
  fetch?: typeof fetch;
  /** Sent to hosts that want a descriptive client (SEC, Treasury). */
  agent?: string;
  /** Minimum gap between requests to one host, ms. Default 120. */
  hostGapMs?: number;
  maxCacheEntries?: number;
  /** How long a failed URL is answered from memory instead of asked again, ms. Default 20 000. 0 disables. */
  failTtlMs?: number;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Sent to hosts that only answer browsers. The Fetch Metadata headers go with
 * it: Nasdaq's edge holds a request that has a Chrome user-agent and no
 * sec-fetch-* open until it times out.
 */
const BROWSER_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'sec-fetch-site': 'same-site',
  'sec-fetch-mode': 'cors',
  'sec-fetch-dest': 'empty',
};

/** First cool-down after a 429 with no Retry-After; doubles per repeat. */
const COOL_429_MS = 60_000;
/** Cool-down once a host has timed out `TIMEOUTS_TO_TRIP` times in a row; doubles per repeat. */
const COOL_TIMEOUT_MS = 30_000;
const TIMEOUTS_TO_TRIP = 3;
const COOL_MAX_MS = 15 * 60_000;

/** Retry-After as ms from `now`: seconds or an HTTP date. null when absent or unreadable. */
export function retryAfterMs(value: string | null | undefined, now: number): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Hosts that ask automated clients to identify themselves rather than look
 * like a browser. Yahoo is here because it answers any Chrome user-agent that
 * arrives without its cookies with HTTP 429, and a plain client with 200.
 */
const DESCRIPTIVE_HOSTS = /(^|\.)(finance\.yahoo\.com|stlouisfed\.org|sec\.gov|treasury\.gov|federalreserve\.gov|bankofcanada\.ca|europa\.eu|bis\.org|imf\.org|oecd\.org)$/;

interface CacheEntry {
  at: number;
  ttl: number;
  body: string;
}

interface HostState {
  /** Requests are refused locally until this time. */
  until: number;
  why: string;
  status?: number;
  /** Cool-downs in a row without a success in between. */
  strikes: number;
  /** Timeouts in a row. */
  timeouts: number;
}

export class Http {
  private readonly fetchImpl: typeof fetch;
  private readonly agent: string;
  private readonly hostGapMs: number;
  private readonly maxCacheEntries: number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<string>>();
  private readonly hostTail = new Map<string, Promise<void>>();
  private readonly healthBySource = new Map<string, SourceHealth>();
  private readonly hosts = new Map<string, HostState>();
  private readonly failed = new Map<string, { at: number; error: SourceError }>();
  private readonly failTtlMs: number;
  private readonly now: () => number;

  constructor(opts: HttpOptions = {}) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.agent = opts.agent ?? 'b1dz-research/0.4 (+https://b1dz.com)';
    this.hostGapMs = opts.hostGapMs ?? 120;
    this.maxCacheEntries = opts.maxCacheEntries ?? 800;
    this.failTtlMs = opts.failTtlMs ?? 20_000;
    this.now = opts.now ?? Date.now;
  }

  async json<T = unknown>(url: string, opts: RequestOptions): Promise<T> {
    const body = await this.text(url, { ...opts, headers: { accept: 'application/json', ...opts.headers } });
    try {
      return JSON.parse(body) as T;
    } catch {
      this.record(opts.source, 'not JSON');
      throw new SourceError(opts.source, `expected JSON, got: ${body.slice(0, 80).replace(/\s+/g, ' ')}`);
    }
  }

  async text(url: string, opts: RequestOptions): Promise<string> {
    const ttl = opts.ttl ?? 300;
    const key = `${opts.method ?? 'GET'} ${url} ${opts.body === undefined ? '' : JSON.stringify(opts.body)}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < hit.ttl * 1000) return hit.body;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    // The same URL failed a moment ago: answer with that failure rather than ask again.
    const bad = this.failed.get(key);
    if (bad) {
      if (this.now() - bad.at < this.failTtlMs) throw bad.error;
      this.failed.delete(key);
    }

    const run = this.request(url, opts)
      .then((body) => {
        if (ttl > 0) this.remember(key, { at: this.now(), ttl, body });
        return body;
      })
      .catch((e: unknown) => {
        if (ttl > 0 && this.failTtlMs > 0 && e instanceof SourceError) {
          if (this.failed.size >= this.maxCacheEntries) this.failed.clear();
          this.failed.set(key, { at: this.now(), error: e });
        }
        throw e;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  /** Drop every cached response (the TUI's Refresh). */
  clearCache(): void {
    this.cache.clear();
    this.failed.clear();
  }

  /** Hosts being left alone right now, for the Data status card. */
  coolingDown(): { host: string; why: string; retryInSec: number }[] {
    const now = this.now();
    return [...this.hosts.entries()]
      .filter(([, s]) => s.until > now)
      .map(([host, s]) => ({ host, why: s.why, retryInSec: Math.ceil((s.until - now) / 1000) }));
  }

  /** Leave `host` alone for a while. `baseMs` doubles with each cool-down in a row, up to 15 minutes. */
  private cool(host: string, why: string, baseMs: number, status?: number, exactMs?: number | null): void {
    const s = this.hosts.get(host) ?? { until: 0, why: '', strikes: 0, timeouts: 0 };
    s.strikes += 1;
    const wait = exactMs ?? baseMs * 2 ** (s.strikes - 1);
    s.until = this.now() + Math.min(COOL_MAX_MS, Math.max(5_000, wait));
    s.why = why;
    s.status = status;
    s.timeouts = 0;
    this.hosts.set(host, s);
  }

  health(): SourceHealth[] {
    return [...this.healthBySource.values()].sort((a, b) => a.source.localeCompare(b.source));
  }

  private remember(key: string, entry: CacheEntry): void {
    if (this.cache.size >= this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, entry);
  }

  /** Requests to one host run one after another, `hostGapMs` apart. */
  private async turn(host: string): Promise<void> {
    const prev = this.hostTail.get(host) ?? Promise.resolve();
    const mine = prev.then(() => new Promise<void>((resolve) => setTimeout(resolve, this.hostGapMs)));
    this.hostTail.set(host, mine);
    await prev;
  }

  private async request(url: string, opts: RequestOptions): Promise<string> {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      throw new SourceError(opts.source, `bad URL: ${url}`);
    }
    const state = this.hosts.get(host);
    if (state && this.now() < state.until) {
      // Not counted in health: nothing was sent.
      throw new SourceError(opts.source, `${state.why}; not asked again for ${Math.ceil((state.until - this.now()) / 1000)}s`, state.status);
    }
    await this.turn(host);

    const headers: Record<string, string> = {
      ...(DESCRIPTIVE_HOSTS.test(host) ? { 'user-agent': this.agent } : BROWSER_HEADERS),
      'accept-language': 'en-US,en;q=0.9',
      ...opts.headers,
    };
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      if (!('content-type' in headers)) headers['content-type'] = 'application/json';
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await this.fetchImpl(url, {
        method: opts.method ?? (body === undefined ? 'GET' : 'POST'),
        headers,
        body,
        signal: ctrl.signal,
        redirect: 'follow',
      });
      const text = await res.text();
      if (!res.ok) {
        const why = res.status === 429 ? 'rate limited (HTTP 429)' : `HTTP ${res.status}`;
        this.record(opts.source, why);
        if (res.status === 429) this.cool(host, why, COOL_429_MS, 429, retryAfterMs(res.headers.get('retry-after'), this.now()));
        else if (state) state.timeouts = 0;
        throw new SourceError(opts.source, why, res.status);
      }
      this.record(opts.source);
      // The host answered: forget its strikes, unless a cool-down began while this request was out.
      const cur = this.hosts.get(host);
      if (cur && cur.until <= this.now()) this.hosts.delete(host);
      return text;
    } catch (e) {
      if (e instanceof SourceError) throw e;
      const timedOut = (e as Error).name === 'AbortError';
      const why = timedOut ? 'timed out' : (e as Error).message || 'network error';
      if (timedOut) {
        const s = this.hosts.get(host) ?? { until: 0, why: '', strikes: 0, timeouts: 0 };
        s.timeouts += 1;
        this.hosts.set(host, s);
        // A host that was just cooled for this is given one try, not three, before the next cool-down.
        if (s.timeouts >= (s.strikes > 0 ? 1 : TIMEOUTS_TO_TRIP)) this.cool(host, 'not answering (timed out)', COOL_TIMEOUT_MS);
      }
      this.record(opts.source, why);
      throw new SourceError(opts.source, why);
    } finally {
      clearTimeout(timer);
    }
  }

  private record(source: string, error?: string): void {
    const h = this.healthBySource.get(source) ?? { source, ok: 0, failed: 0 };
    const now = new Date().toISOString();
    if (error) {
      h.failed += 1;
      h.lastError = error;
      h.lastErrorAt = now;
    } else {
      h.ok += 1;
      h.lastOkAt = now;
    }
    this.healthBySource.set(source, h);
  }
}

/**
 * Try providers in order and return the first that answers. The winner's
 * name becomes the card's `source`; the losers are listed in `notes` so a
 * substituted provider is always labelled.
 */
export async function firstOf<T>(
  providers: { name: string; run: () => Promise<T> }[],
): Promise<{ value: T; source: string; skipped: string[] }> {
  const skipped: string[] = [];
  let last: unknown;
  for (const p of providers) {
    try {
      const value = await p.run();
      return { value, source: p.name, skipped };
    } catch (e) {
      last = e;
      skipped.push(`${p.name} unavailable (${(e as Error).message.replace(/^[^:]+:\s*/, '')})`);
    }
  }
  throw last instanceof Error ? last : new Error('no provider answered');
}

/** Parse CSV text (quoted fields, embedded commas and newlines) into rows of strings. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** CSV with a header row to objects keyed by header. */
export function csvObjects(text: string, delimiter = ','): Record<string, string>[] {
  const rows = parseCsv(text, delimiter);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Number from provider text: "$1,234.5", "12.3%", "(4.2)", "N/A", "--" -> number or null. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s || /^(n\/?a|--?|null|nan|\.)$/i.test(s)) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  let mult = 1;
  const suffix = /([kmbt])$/i.exec(s);
  if (suffix && /^[-+$\d.,\s]+[kmbt]$/i.test(s)) {
    mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[suffix[1].toLowerCase() as 'k' | 'm' | 'b' | 't'];
    s = s.slice(0, -1);
  }
  s = s.replace(/[$,%\s]/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  return sign * mult * Number(s);
}
