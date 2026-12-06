/**
 * Agentic Advisor: Finance, the paid store plugin (server only).
 *
 * The commands are the prompt files of @profullstack/agentic-advisor-finance
 * (/analyze, /cashflow, /runway, /pnl, /spend, /forecast). b1dz gates them on
 * an active subscription install (user_installed_plugins.paid_until), feeds
 * them the figures the user pastes and, when asked, a snapshot of the user's
 * own b1dz trading account, and runs them on c0mpute first with OpenAI and
 * Claude as fallbacks (@profullstack/ai-providers).
 *
 * Limits: ADVISOR_DAILY_QUERIES answers a day per account, and
 * ADVISOR_PAID_MONTHLY_CAP_USD of paid-fallback cost a month, after which
 * answers come from c0mpute only. Every answer is a row in ai_usage with
 * kind 'advisor', so it never counts against the Pro analyst cap.
 *
 * Analysis, not financial, tax or legal advice.
 */
import { DISCLAIMER, advisorLink, expand, loadCommands, splitCommand } from '@profullstack/agentic-advisor-finance';
import { createAiProviders, type AiRouter, type TextResult } from '@profullstack/ai-providers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dayStart, isAdminUser, modelPrice, monthStart } from './monetization';

export const ADVISOR_PLUGIN_ID = 'agentic-advisor-finance';
export const ADVISOR_KIND = 'advisor';
/** /board needs the Board as a Service tools, which b1dz does not run. */
const EXCLUDED = new Set(['board']);
export const BOARD_NOTE = '/board runs on Board as a Service (board.saas.pit.world), not inside b1dz. Use /runway, /cashflow or /pnl here to get the figures ready for it.';

export const ADVISOR_MAX_LINE = 4000;

type Db = Pick<SupabaseClient, 'from'>;

function envNum(name: string, fallback: number): number {
  const v = Number((process.env as Record<string, string | undefined>)[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export interface AdvisorConfig {
  dailyQueries: number;
  paidMonthlyCapUsd: number;
  maxDataChars: number;
  maxTokens: number;
}

export function advisorConfig(): AdvisorConfig {
  return {
    dailyQueries: Math.floor(envNum('ADVISOR_DAILY_QUERIES', 40)),
    paidMonthlyCapUsd: envNum('ADVISOR_PAID_MONTHLY_CAP_USD', 5),
    maxDataChars: Math.floor(envNum('ADVISOR_MAX_DATA_CHARS', 40_000)),
    maxTokens: Math.max(500, Math.min(8000, Math.floor(envNum('ADVISOR_MAX_TOKENS', 3000)))),
  };
}

export interface AdvisorCommand {
  name: string;
  description: string;
  argumentHint: string;
  usage: string;
}

/** The commands b1dz serves, from the package's own prompt files. */
export function advisorCommands(): AdvisorCommand[] {
  return loadCommands()
    .filter((c) => !EXCLUDED.has(c.name))
    .map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint, usage: `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}` }));
}

// ── Access ─────────────────────────────────────────────────────────────────

export interface InstallRow {
  status: string;
  paid_until: string | null;
}

/** A subscription install is live only while paid_until is in the future. */
export function installIsPaid(row: InstallRow | null | undefined, now: number): boolean {
  if (!row || row.status !== 'active' || !row.paid_until) return false;
  const until = Date.parse(row.paid_until);
  return Number.isFinite(until) && until > now;
}

export interface AdvisorAccess {
  ok: boolean;
  paidUntil: string | null;
  /** True when access comes from being a b1dz admin, not a paid install. */
  admin: boolean;
}

export async function readInstall(db: Db, userId: string): Promise<InstallRow | null> {
  const { data, error } = await db.from('user_installed_plugins').select('status, paid_until').eq('user_id', userId).eq('plugin_id', ADVISOR_PLUGIN_ID).maybeSingle();
  if (error) throw new Error(`install read: ${error.message}`);
  return (data as InstallRow | null) ?? null;
}

export function resolveAccess(row: InstallRow | null, userId: string, now: number): AdvisorAccess {
  if (installIsPaid(row, now)) return { ok: true, paidUntil: row!.paid_until, admin: false };
  if (isAdminUser(userId)) return { ok: true, paidUntil: null, admin: true };
  return { ok: false, paidUntil: row?.paid_until ?? null, admin: false };
}

// ── Usage ──────────────────────────────────────────────────────────────────

export interface AdvisorUsage {
  todayQueries: number;
  monthPaidCostUsd: number;
}

export async function readAdvisorUsage(db: Db, userId: string, now: number): Promise<AdvisorUsage> {
  const { data, error } = await db
    .from('ai_usage')
    .select('at, cost_usd')
    .eq('user_id', userId)
    .eq('kind', ADVISOR_KIND)
    .gte('at', new Date(monthStart(now)).toISOString());
  if (error) throw new Error(`ai_usage read: ${error.message}`);
  const rows = (data ?? []) as { at: string; cost_usd: number | string }[];
  const today = dayStart(now);
  return {
    todayQueries: rows.filter((r) => Date.parse(r.at) >= today).length,
    monthPaidCostUsd: rows.reduce((s, r) => s + Number(r.cost_usd || 0), 0),
  };
}

/** USD per million tokens for the paid fallbacks. c0mpute jobs are not billed per answer here. */
const OPENAI_PRICES: { match: RegExp; input: number; output: number }[] = [
  { match: /^gpt-5-mini/, input: 0.25, output: 2 },
  { match: /^gpt-5-nano/, input: 0.05, output: 0.4 },
];

export function advisorCostUsd(provider: string, model: string, usage: { inputTokens: number; outputTokens: number }): number {
  if (provider === 'c0mpute') return 0;
  const p = (provider === 'openai' ? OPENAI_PRICES.find((x) => x.match.test(model)) : undefined) ?? modelPrice(model);
  return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
}

// ── Prompt ─────────────────────────────────────────────────────────────────

const B1DZ_CONTEXT = `You are running inside b1dz (b1dz.com), a trading terminal. No Mercury, CoinPay or QuickBooks plugin is connected here and you cannot call tools. Work only from the figures in the user's message: what they typed, the data they pasted, their b1dz account snapshot when one is included (trading P&L, venue balances and recent trades, in USD), and b1dz market data when it is included (research cards for a ticker the user named: price, fundamentals, technicals, each with its source and date). Use the market data before asking for anything: cite the card and its date for every figure. If the data a step needs is still missing, say exactly what is missing and ask the user to paste it (figures or CSV). Never invent numbers.
For a question about buying or selling a security: set out what the data shows (valuation, trend, the user's exposure if known) and what would change the picture, then stop. Do not tell the user to buy, sell or hold, and do not promise a recommendation. This replaces any instruction above about charts: never write HTML, never offer a chart or a file, never mention /push. b1dz shows text and markdown tables only.`;

export interface AdvisorInput {
  command?: unknown;
  data?: unknown;
  includeAccount?: unknown;
}

export interface BuiltPrompt {
  command: string;
  system: string;
  user: string;
}

export type BuildResult = { ok: true; prompt: BuiltPrompt } | { ok: false; status: 400; error: string };

/** Turn what the user typed into the system + user messages. A line with no slash command is /analyze. */
export function buildAdvisorPrompt(input: { line: string; data?: string; account?: string | null; market?: string | null }, cfg: AdvisorConfig, today = new Date()): BuildResult {
  const raw = input.line.trim();
  if (!raw) return { ok: false, status: 400, error: 'command is required, e.g. "/runway cash 120000, burn 15000 a month"' };
  if (raw.length > ADVISOR_MAX_LINE) return { ok: false, status: 400, error: `command is too long (${ADVISOR_MAX_LINE.toLocaleString('en-US')} characters at most); put tables in data` };
  const data = (input.data ?? '').trim();
  if (data.length > cfg.maxDataChars) return { ok: false, status: 400, error: `data is too long (${cfg.maxDataChars.toLocaleString('en-US')} characters at most); paste a summary or fewer rows` };

  const all = loadCommands();
  const named = /^\s*\/([A-Za-z][\w-]*)/.exec(raw)?.[1]?.toLowerCase();
  if (named && EXCLUDED.has(named)) return { ok: false, status: 400, error: BOARD_NOTE };
  const allowed = all.filter((c) => !EXCLUDED.has(c.name));
  if (named && !allowed.some((c) => c.name === named)) {
    return { ok: false, status: 400, error: `unknown command /${named}. Commands: ${allowed.map((c) => `/${c.name}`).join(', ')}` };
  }
  const line = named ? raw : `/analyze ${raw}`;
  const hit = splitCommand(line, allowed);
  if (!hit) return { ok: false, status: 400, error: 'could not read that command' };

  const [system, user] = expand(line, allowed, today);
  const parts = [user.content];
  if (input.market) parts.push(`b1dz market data:\n${input.market}`);
  if (input.account) parts.push(`My b1dz account snapshot (JSON, USD):\n${input.account}`);
  if (data) parts.push(`Data I pasted:\n${data}`);
  return { ok: true, prompt: { command: hit.command.name, system: `${system.content}\n\n${B1DZ_CONTEXT}`, user: parts.join('\n\n') } };
}

// ── Market data ────────────────────────────────────────────────────────────

export interface MarketHit {
  kind: string;
  label: string;
  dashboard: string;
  params?: Record<string, string>;
}

export interface MarketDeps {
  search(query: string): Promise<MarketHit[]>;
  /** Card ids for a security on this dashboard, best first. */
  cardsFor(hit: MarketHit): string[];
  /** One card as text with its title, source and date; null when it has no data. */
  runCard(id: string, params: Record<string, string>): Promise<string | null>;
}

const MARKET_STOP = new Set(['should', 'would', 'could', 'buy', 'sell', 'hold', 'more', 'less', 'stock', 'stocks', 'shares', 'share', 'the', 'and', 'for', 'what', 'how', 'why', 'when', 'about', 'with', 'much', 'many', 'now', 'today', 'price', 'worth', 'good', 'bad', 'time', 'think', 'analyze', 'cashflow', 'runway', 'pnl', 'spend', 'forecast', 'last', 'next', 'month', 'months', 'year', 'quarter', 'cash', 'burn', 'revenue']);
export const MARKET_MAX_CARDS = 4;
const MARKET_CARD_CHARS = 3500;

/** What to look up: cashtags and ALL-CAPS tickers first, then the other content words. At most four tries. */
export function tickerCandidates(line: string): string[] {
  const text = line.replace(/^\s*\/[\w-]+/, ' ');
  const tags = [...text.matchAll(/\$([A-Za-z]{1,6})\b/g)].map((m) => m[1].toUpperCase());
  const caps = [...text.matchAll(/\b[A-Z]{2,5}\b/g)].map((m) => m[0]);
  const words = text.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length >= 3 && !MARKET_STOP.has(w) && !/^\d/.test(w));
  return [...new Set([...tags, ...caps, ...words])].slice(0, 4);
}

/**
 * Research cards for the first security the line names, as text. Null when the
 * line names none: a /runway about a company's own cash gets no market data.
 */
export async function marketContext(line: string, deps: MarketDeps): Promise<{ symbol: string; text: string } | null> {
  for (const q of tickerCandidates(line)) {
    const hits = await deps.search(q).catch(() => [] as MarketHit[]);
    const hit = hits.find((h) => h.kind === 'security' && h.params && Object.keys(h.params).length > 0);
    if (!hit) continue;
    const ids = deps.cardsFor(hit).slice(0, MARKET_MAX_CARDS);
    const cards = (await Promise.all(ids.map((id) => deps.runCard(id, hit.params!).catch(() => null)))).filter((t): t is string => !!t);
    if (cards.length === 0) return null;
    return { symbol: hit.label, text: cards.map((t) => t.slice(0, MARKET_CARD_CHARS)).join('\n\n') };
  }
  return null;
}

/**
 * The pack's /analyze prompt asks for HTML charts, which b1dz cannot show. The
 * prompt says not to; this removes one a small model wrote anyway: the chart's
 * own heading (when it has one) through the end of the html block.
 */
export function stripCharts(text: string): string {
  return text
    .replace(/(^|\n)(?:-{3,}\s*\n+)?#{1,6}[^\n]*\b(?:chart|html)\b[^\n]*\n(?:(?!\n#{1,6} )[\s\S])*?```html[\s\S]*?(?:```|$)/gi, '$1')
    .replace(/```html[\s\S]*?(?:```|$)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(\n-{3,}\s*)+$/g, '')
    .trimEnd();
}

/** The disclaimer is always there; the c0mpute line only when a c0mpute node answered. */
export function finishAdvisorAnswer(text: string, provider: string): string {
  let t = stripCharts(String(text ?? ''));
  if (!t.includes(DISCLAIMER)) t += `\n\n${DISCLAIMER}`;
  return provider === 'c0mpute' ? `${t}\n\nAnalyzed on c0mpute: ${advisorLink('profullstack')}` : t;
}

// ── The call ───────────────────────────────────────────────────────────────

export interface AdvisorDeps {
  readInstall(userId: string): Promise<InstallRow | null>;
  readUsage(userId: string, now: number): Promise<AdvisorUsage>;
  record(row: { userId: string; model: string; inputTokens: number; outputTokens: number; costUsd: number }): Promise<void>;
  accountSnapshot(userId: string): Promise<string | null>;
  /** b1dz research cards for a ticker the line names, or null. Optional: tests and callers without research leave it out. */
  marketContext?(line: string): Promise<{ symbol: string; text: string } | null>;
  generate(req: { system: string; user: string; maxTokens: number; only?: string[] }): Promise<Pick<TextResult, 'text' | 'model' | 'provider' | 'usage'>>;
  now?: () => number;
}

export interface AdvisorResult {
  answer: string;
  command: string;
  provider: string;
  model: string;
  usedAccount: boolean;
  /** The security whose b1dz market data went into the answer, when the question named one. */
  marketSymbol: string | null;
  allowance: { todayQueries: number; dailyQueries: number; paidUntil: string | null };
}

export interface AdvisorOutcome {
  status: number;
  body: AdvisorResult | Record<string, unknown>;
}

const locks = new Map<string, Promise<unknown>>();
/** One answer at a time per account, so parallel calls cannot slip past the daily limit. */
async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  locks.set(key, next);
  try {
    return await next;
  } finally {
    if (locks.get(key) === next) locks.delete(key);
  }
}

export const NOT_SUBSCRIBED = 'Agentic Advisor: Finance is a paid plugin. Buy it in the b1dz store to use these commands.';

export async function askAdvisor(userId: string, input: AdvisorInput, deps: AdvisorDeps, cfg: AdvisorConfig = advisorConfig()): Promise<AdvisorOutcome> {
  const line = typeof input.command === 'string' ? input.command : '';
  const data = typeof input.data === 'string' ? input.data : '';
  const wantAccount = input.includeAccount === true;
  const now = (deps.now ?? Date.now)();

  const access = resolveAccess(await deps.readInstall(userId), userId, now);
  if (!access.ok) {
    return { status: 402, body: { error: NOT_SUBSCRIBED, reason: access.paidUntil ? 'expired' : 'not_installed', pluginId: ADVISOR_PLUGIN_ID, storeUrl: '/store#advisors' } };
  }

  return serialized(userId, async () => {
    const usage = await deps.readUsage(userId, now);
    if (usage.todayQueries >= cfg.dailyQueries) {
      return { status: 429, body: { error: `Daily limit reached (${cfg.dailyQueries} advisor answers a day). It resets at 00:00 UTC.`, reason: 'daily_limit' } };
    }

    // Build once without the account to refuse a bad command before any read.
    const check = buildAdvisorPrompt({ line, data }, cfg);
    if (!check.ok) return { status: check.status, body: { error: check.error } };
    const [account, market] = await Promise.all([
      wantAccount ? deps.accountSnapshot(userId).catch(() => null) : null,
      deps.marketContext ? deps.marketContext(line).catch(() => null) : null,
    ]);
    const built = buildAdvisorPrompt({ line, data, account, market: market?.text ?? null }, cfg);
    if (!built.ok) return { status: built.status, body: { error: built.error } };

    // Past the paid-fallback cap, only the c0mpute network answers.
    const only = usage.monthPaidCostUsd >= cfg.paidMonthlyCapUsd ? ['c0mpute'] : undefined;
    let out;
    try {
      out = await deps.generate({ system: built.prompt.system, user: built.prompt.user, maxTokens: cfg.maxTokens, only });
    } catch (e) {
      console.error('[advisor] call failed', (e as Error).message);
      return { status: 502, body: { error: 'The advisor could not answer right now. Try again in a minute.' } };
    }
    if (!out.text.trim()) return { status: 502, body: { error: 'The advisor returned no answer. Try rephrasing, or paste less data.' } };

    const costUsd = advisorCostUsd(out.provider, out.model, out.usage);
    await deps.record({ userId, model: `${out.provider}:${out.model}`, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, costUsd });
    return {
      status: 200,
      body: {
        answer: finishAdvisorAnswer(out.text, out.provider),
        command: built.prompt.command,
        provider: out.provider,
        model: out.model,
        usedAccount: !!account,
        marketSymbol: market?.symbol ?? null,
        allowance: { todayQueries: usage.todayQueries + 1, dailyQueries: cfg.dailyQueries, paidUntil: access.paidUntil },
      },
    };
  });
}

// ── Production deps ────────────────────────────────────────────────────────

let router: AiRouter | undefined;
/** One router per process so provider parking and fallback rotation see every call. */
function ai(): AiRouter {
  // c0mpute gets a short leash: a subscriber is waiting, and the fallback only helps if it starts soon.
  router ??= createAiProviders({
    c0mpute: { timeoutMs: envNum('ADVISOR_C0MPUTE_TIMEOUT_MS', 90_000), stallMs: envNum('ADVISOR_C0MPUTE_STALL_MS', 45_000) },
    router: { onAttempt: (e) => { if (!e.ok) console.warn(`[advisor] ${e.provider} failed (${e.kind ?? 'error'}) in ${e.ms}ms: ${e.error ?? ''}`); } },
  });
  return router;
}

/** One call that only the c0mpute network may answer (no paid fallback). Shared with the analyst. */
export function c0mputeOnly(req: { system: string; user: string; maxTokens: number; feature: string; timeoutMs?: number }) {
  return ai().streamText({ system: req.system, user: req.user, maxTokens: req.maxTokens, feature: req.feature, only: ['c0mpute'], ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}) });
}

const SNAPSHOT_MAX_CHARS = 16_000;

export function advisorDeps(admin: SupabaseClient): AdvisorDeps {
  return {
    readInstall: (userId) => readInstall(admin, userId),
    readUsage: (userId, now) => readAdvisorUsage(admin, userId, now),
    async record(r) {
      const { error } = await admin.from('ai_usage').insert({
        user_id: r.userId,
        kind: ADVISOR_KIND,
        // The tier column only knows pro/free/agent; a paid plugin user is filed as pro.
        tier: 'pro',
        model: r.model,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        cost_usd: Math.round(r.costUsd * 1e6) / 1e6,
      });
      if (error) console.error('[advisor] usage record failed', error.message);
    },
    async accountSnapshot(userId) {
      const { loadSources, pnlSummary, recentTrades, venueBalances } = await import('./agent-overlord');
      const sources = await loadSources({ admin, userId } as never);
      const trade = sources['crypto-trade']?.payload ?? null;
      const now = Date.now();
      const snapshot = {
        pnl: pnlSummary(trade, now, 0, 30),
        balances: venueBalances(sources['crypto-arb']?.payload ?? null, trade, now),
        recentTrades: recentTrades(sources, [], 40),
      };
      const text = JSON.stringify(snapshot);
      if (text.length <= SNAPSHOT_MAX_CHARS) return text;
      // Too big for a small model: keep the totals, drop the per-trade and per-day rows.
      return JSON.stringify({ pnl: { ...snapshot.pnl, series: undefined }, balances: snapshot.balances });
    },
    async marketContext(line) {
      const { registry } = await import('@b1dz/research');
      const { cardAsText, researchSearch, runResearchCard } = await import('./research-api');
      const reg = registry();
      return marketContext(line, {
        search: (q) => researchSearch(q),
        cardsFor(hit) {
          const crypto = hit.dashboard === 'crypto';
          // The dashboard's own lead cards, then the technical read and the advis0r score.
          const lead = reg.dashboard(hit.dashboard)?.tabs[0]?.cards.slice(0, 2) ?? [];
          const extra = crypto ? ['crypto.technical-summary', 'crypto.advis0r'] : ['technicals.summary', 'equities.advis0r'];
          return [...new Set([...lead, ...extra])].filter((id) => reg.card(id));
        },
        async runCard(id, params) {
          const r = await runResearchCard(id, params);
          if (r.status !== 200 || 'error' in r.body) return null;
          const run = r.body as import('@b1dz/research').CardRun;
          return `### ${run.title} (${run.id})\nSource: ${run.source}${run.asOf ? `, as of ${run.asOf}` : ''}\n${cardAsText(run, 110, 30)}`;
        },
      });
    },
    generate: (req) => ai().streamText({ system: req.system, user: req.user, maxTokens: req.maxTokens, feature: 'b1dz-advisor', ...(req.only ? { only: req.only } : {}) }),
  };
}

/** What the page and GET /api/advisor/finance show: commands, access, today's count. */
export async function advisorStatus(admin: SupabaseClient, userId: string | null, now = Date.now()) {
  const cfg = advisorConfig();
  const commands = advisorCommands();
  if (!userId) return { commands, access: { ok: false, paidUntil: null, admin: false }, allowance: null };
  const access = resolveAccess(await readInstall(admin, userId), userId, now);
  const usage = access.ok ? await readAdvisorUsage(admin, userId, now) : null;
  return { commands, access, allowance: usage ? { todayQueries: usage.todayQueries, dailyQueries: cfg.dailyQueries } : null };
}
