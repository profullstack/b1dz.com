/**
 * The b1dz AI analyst: one question, answered by the latest Opus from the
 * research cards the question needs (or the cards the caller is looking at).
 *
 * Two steps so the caller can refuse BEFORE spending: prepareAnalyst() runs
 * the cards and builds the prompt (its size bounds the worst-case cost), and
 * callAnalyst() makes the one Messages call and returns the usage block, from
 * which the real cost is recorded.
 *
 * House rule: c0mpute first, Claude as the fallback. answerAnalyst() asks the
 * c0mpute network with a compact copy of the prompt (open models have a small
 * context) and falls back to the Anthropic Messages API (dep-free fetch,
 * matching strategy-ai.ts and @b1dz/ai-analyzer) when c0mpute fails or there
 * is no c0mpute key. Before this the analyst called Claude only, so a rejected
 * Anthropic key took it down entirely.
 *
 * Research only, not investment advice.
 */
import { resolveAnthropicModel } from '@b1dz/ai-analyzer';
import { registry, type SearchHit } from '@b1dz/research';
import { usageCostUsd, worstCaseCostUsd, type Usage } from './monetization';

export const ANALYST_MAX_CARDS = 4;

function envRaw(name: string): string | undefined {
  const v = (process.env as Record<string, string | undefined>)[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}
export const analystModelSetting = () => envRaw('ANALYST_AI_MODEL') ?? 'latest';
export const analystMaxTokens = () => Math.max(1000, Math.min(16000, Number(envRaw('ANALYST_MAX_TOKENS') ?? 6000) || 6000));
const analystEffort = () => (['low', 'medium', 'high'].includes(envRaw('ANALYST_EFFORT') ?? '') ? envRaw('ANALYST_EFFORT')! : 'medium');

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export interface CardRef {
  id: string;
  params?: Record<string, string>;
}

export interface CardContext {
  id: string;
  title: string;
  source: string;
  asOf?: string;
  text: string;
}

export interface AnalystDeps {
  runCard: (id: string, params: Record<string, string>) => Promise<CardContext | null>;
  search: (query: string) => Promise<SearchHit[]>;
}

export const SYSTEM_PROMPT = `You are the b1dz research analyst. Answer the user's market question from the research cards supplied (tables from public and official sources), plus general knowledge where the cards are silent.
- Lead with the answer in one or two sentences, then the evidence: name the card and its source for every figure you use, with the data date when given.
- Say plainly when the cards do not cover something or the data is stale. Never invent a number.
- Keep it under about 250 words unless the question needs a table.
- This is research, not investment advice: no instructions to buy or sell.`;

/**
 * "Is this a good buy?", "should I buy more X", "give me a full report on X":
 * a question about a security as a whole. It gets a complete report, not the
 * short answer.
 */
export const REPORT_QUESTION = /\b(good|bad|smart|safe) (buy|investment|bet|entry)\b|\bworth (buying|owning|holding|it)\b|\bshould i (buy|sell|hold|add|own|get)\b|\bbuy( more)?,? (or|and) (sell|hold)\b|\b(full|complete|detailed|deep) (report|analysis|breakdown|dive|rundown)\b|\b(report|rundown|deep dive|breakdown) on\b|\bwhat do you think (of|about)\b|\bbull(ish)? (and|or|vs\.?) bear(ish)?\b|\boverall (view|take|picture)\b/i;

export const REPORT_PROMPT = `You are the b1dz research analyst. Write a complete research report on the security the user asks about, from the research cards supplied (tables from public and official sources, and advis0r.com research when included).
Use exactly these sections, each with a markdown heading, and leave out a section only when no card covers it (say which, in one line, at the end):
## Bottom line
Two or three sentences: what the evidence adds up to, and how strong it is. Describe the balance of the evidence. Do not tell the user to buy, sell or hold.
## Price and trend
Last price and change, the 52-week range, where it sits against its moving averages, the technical verdict and the levels that matter.
## Valuation and fundamentals
The multiples and financial figures the cards give, and what they say.
## advis0r research
advis0r's score, confidence and thesis, and the date of its report. If that report is old, say so.
## Catalysts
## Risks
## What would change the picture
The specific prices, events or figures that would strengthen or weaken the case.
## Sources
One line per card used: its name, source and data date.
Rules: name the card for every figure. Where two cards disagree, show both figures and their dates instead of picking one. Never invent a number; write "not in the cards" instead. This is research, not investment advice.`;

function cleanCards(given: unknown): CardRef[] {
  if (!Array.isArray(given)) return [];
  const out: CardRef[] = [];
  for (const g of given) {
    if (!g || typeof g !== 'object') continue;
    const id = String((g as { id?: unknown }).id ?? '');
    if (!registry().card(id)) continue;
    const raw = (g as { params?: unknown }).params;
    const params: Record<string, string> = {};
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === 'string' || typeof v === 'number') params[k] = String(v).slice(0, 200);
      }
    }
    out.push({ id, params });
    if (out.length >= ANALYST_MAX_CARDS) break;
  }
  return out;
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'what', 'how', 'why', 'does', 'do', 'it', 'its', 'vs', 'with', 'me', 'about', 'now', 'today', 'this', 'that']);

/** A question about the chart itself: answered from the technicals cards instead of the ticker's overview. */
export const TECHNICAL_QUESTION = /\b(technicals?|chart|support|resistance|trend ?lines?|breakouts?|breakdowns?|patterns?|candles?|candlesticks?|fib(onacci)?|retracements?|rsi|macd|moving averages?|golden cross|death cross|double (top|bottom)|head and shoulders|triangle|wedge|overbought|oversold)\b/i;

const isSecurity = (h: SearchHit) => h.kind === 'security' && !!h.params && Object.keys(h.params).length > 0;

/** Words that are never the name of a security in a question, however long. */
const NOT_A_NAME = new Set(['should', 'would', 'could', 'stock', 'stocks', 'share', 'shares', 'price', 'prices', 'about', 'think', 'where', 'which', 'there', 'their', 'support', 'resistance', 'trend', 'trends', 'chart', 'charts', 'today', 'right', 'worth', 'buying', 'selling', 'holding', 'report', 'analysis', 'breakdown', 'rundown', 'breaking', 'breakout', 'triangle', 'earnings', 'dividend', 'dividends', 'yield', 'going', 'looks', 'looking', 'still', 'market', 'markets', 'investment', 'complete', 'detailed', 'really', 'better', 'against', 'before', 'after', 'level', 'levels', 'pattern', 'patterns', 'moving', 'average', 'averages', 'overbought', 'oversold', 'retracement', 'fibonacci', 'candle', 'candles', 'please', 'thanks', 'curve', 'inverted', 'rates', 'inflation', 'credit', 'sector', 'sectors', 'index', 'indices', 'crypto', 'coins', 'company', 'companies']);

/**
 * The security a question names. Searching for the whole sentence finds
 * nothing ("where is NVDA support?" matched no symbol, and the cards then fell
 * back to their default, AAPL). So: cashtags and ALL-CAPS tickers first, then
 * the sentence as before, then its longer words (a company name like nvidia).
 */
export async function findSecurity(question: string, search: AnalystDeps['search']): Promise<SearchHit | undefined> {
  const tags = [...question.matchAll(/\$([A-Za-z]{1,6})\b/g)].map((m) => m[1].toUpperCase());
  const caps = [...question.matchAll(/\b[A-Z]{2,5}(?:-[A-Z]{3})?\b/g)].map((m) => m[0]);
  const names = question.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length >= 5 && !NOT_A_NAME.has(w) && !STOP.has(w));
  for (const q of [...new Set([...tags, ...caps])].slice(0, 3)) {
    const hit = (await search(q).catch(() => [] as SearchHit[])).find(isSecurity);
    if (hit) return hit;
  }
  const whole = (await search(question).catch(() => [] as SearchHit[])).find(isSecurity);
  if (whole) return whole;
  for (const q of [...new Set(names)].slice(0, 2)) {
    const hit = (await search(q).catch(() => [] as SearchHit[])).find(isSecurity);
    if (hit) return hit;
  }
  return undefined;
}

/** Cards for a question nobody chose cards for: a ticker's dashboard if it names one, else the best title matches. */
export async function pickCards(question: string, deps: Pick<AnalystDeps, 'search'>): Promise<CardRef[]> {
  const reg = registry();
  const sec = await findSecurity(question, deps.search);
  if (sec && TECHNICAL_QUESTION.test(question)) {
    const crypto = sec.dashboard === 'crypto';
    const ids = crypto ? ['crypto.technical-summary', 'crypto.trendlines', 'crypto.patterns'] : ['technicals.summary', 'technicals.trendlines', 'technicals.patterns'];
    return ids.filter((id) => reg.card(id)).map((id) => ({ id, params: sec.params }));
  }
  if (sec) {
    const dash = reg.dashboard(sec.dashboard);
    const lead = dash?.tabs[0]?.cards.filter((id) => reg.card(id)) ?? [];
    if (REPORT_QUESTION.test(question)) {
      // A report covers the whole security: the overview, then the technical read.
      const technical = sec.dashboard === 'crypto' ? 'crypto.technical-summary' : 'technicals.summary';
      const ids = [...new Set([...lead.slice(0, 3), technical])].filter((id) => reg.card(id)).slice(0, ANALYST_MAX_CARDS);
      if (ids.length) return ids.map((id) => ({ id, params: sec.params }));
    }
    const ids = lead.slice(0, 3);
    if (ids.length) return ids.map((id) => ({ id, params: sec.params }));
  }
  const words = question.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
  const scored = reg
    .allCards()
    .filter((c) => !c.needsKey)
    .map((c) => {
      const hay = `${c.title} ${c.description ?? ''} ${c.id}`.toLowerCase();
      return { id: c.id, score: words.reduce((s, w) => s + (hay.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => ({ id: x.id }));
  return scored.length ? scored : [{ id: 'overview.us-indices' }, { id: 'rates.curve' }, { id: 'macro.news-markets' }];
}

/** How much of each card a c0mpute model gets: the open models have a far smaller context than Claude. */
export const C0MPUTE_CARD_CHARS = 3500;

/**
 * When the cards are about one security, add advis0r's own research on it
 * (advis0r.com: score, thesis, catalysts, risks; a technical report for a coin)
 * unless it is already there. It is our research product, and it is the card
 * that speaks to "is this a good buy" where a quote or a chart does not. It
 * rides on top of the usual card limit instead of pushing a chosen card out.
 */
export function withAdvis0r(refs: CardRef[]): CardRef[] {
  const about = refs.find((r) => r.params?.symbol);
  if (!about) return refs;
  const id = about.id.startsWith('crypto.') ? 'crypto.advis0r' : 'equities.advis0r';
  if (refs.some((r) => r.id === id) || !registry().card(id)) return refs;
  return [...refs, { id, params: { symbol: about.params!.symbol } }];
}

export interface PreparedAnalyst {
  question: string;
  user: string;
  /** The same prompt with each card cut to C0MPUTE_CARD_CHARS, for the c0mpute attempt. */
  userCompact: string;
  /** SYSTEM_PROMPT, or REPORT_PROMPT for a whole-security question with cards about one. */
  system: string;
  report: boolean;
  sources: Omit<CardContext, 'text'>[];
  promptChars: number;
}

export async function prepareAnalyst(input: { question: string; cards?: unknown }, deps: AnalystDeps): Promise<PreparedAnalyst> {
  const question = String(input.question ?? '').trim().slice(0, 2000);
  const chosen = cleanCards(input.cards);
  const refs = withAdvis0r(chosen.length ? chosen : await pickCards(question, deps));
  const runs = (await Promise.all(refs.map((r) => deps.runCard(r.id, r.params ?? {}).catch(() => null)))).filter((x): x is CardContext => !!x);
  const block = (r: CardContext, max: number) => `### ${r.title} (${r.id})\nSource: ${r.source}${r.asOf ? `, as of ${r.asOf}` : ''}\n${r.text.slice(0, max)}`;
  const wrap = (blocks: string[]) => `Research cards:\n\n${blocks.join('\n\n') || '(no card data was available)'}\n\nQuestion: ${question}`;
  const user = wrap(runs.map((r) => block(r, 12_000)));
  const report = REPORT_QUESTION.test(question) && refs.some((r) => r.params?.symbol);
  const system = report ? REPORT_PROMPT : SYSTEM_PROMPT;
  return {
    question,
    user,
    userCompact: wrap(runs.map((r) => block(r, C0MPUTE_CARD_CHARS))),
    system,
    report,
    sources: runs.map(({ id, title, source, asOf }) => ({ id, title, source, ...(asOf ? { asOf } : {}) })),
    promptChars: user.length + system.length,
  };
}

export async function analystWorstCase(apiKey: string, prepared: PreparedAnalyst, fetchImpl?: FetchLike): Promise<{ model: string; worstCaseUsd: number }> {
  const model = await resolveAnthropicModel(apiKey, analystModelSetting(), fetchImpl);
  return { model, worstCaseUsd: worstCaseCostUsd(model, prepared.promptChars, analystMaxTokens()) };
}

export interface AnalystAnswer {
  answer: string;
  model: string;
  usage: Usage;
  costUsd: number;
}

export async function callAnalyst(apiKey: string, model: string, prepared: PreparedAnalyst, fetchImpl: FetchLike): Promise<AnalystAnswer> {
  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model,
      max_tokens: analystMaxTokens(),
      system: prepared.system,
      output_config: { effort: analystEffort() },
      messages: [{ role: 'user', content: prepared.user }],
    }),
    signal: AbortSignal.timeout(110_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`anthropic http ${res.status}: ${text.slice(0, 200)}`);
  const body = JSON.parse(text) as { model?: string; content?: { type: string; text?: string }[]; usage?: Usage; stop_reason?: string };
  const usage = body.usage ?? {};
  const used = body.model ?? model;
  let answer = (body.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim();
  if (body.stop_reason === 'refusal') answer = 'The analyst declined to answer that question.';
  if (!answer) answer = 'The analyst returned no answer. Try rephrasing the question.';
  return { answer, model: used, usage, costUsd: usageCostUsd(used, usage) };
}

// ── c0mpute first ──────────────────────────────────────────────────────────

/** One text call on the c0mpute network. Throws when no node answers. */
export type C0mputeAsk = (req: { system: string; user: string; maxTokens: number }) => Promise<{ text: string; model: string; inputTokens: number; outputTokens: number }>;

/** The Claude model to price the worst case with when there is no Anthropic key to resolve "latest". */
export const NOMINAL_FALLBACK_MODEL = 'claude-opus-5-5';

/**
 * Answer on c0mpute, else on Claude. `c0mpute` is null when there is no
 * c0mpute key; `apiKey` is empty when there is no Anthropic key. A c0mpute
 * answer costs nothing against the caps: it is not billed per answer here.
 */
export async function answerAnalyst(
  prepared: PreparedAnalyst,
  opts: { c0mpute: C0mputeAsk | null; apiKey: string; model: string; fetchImpl: FetchLike },
): Promise<AnalystAnswer> {
  let c0mputeError: unknown;
  if (opts.c0mpute) {
    try {
      const r = await opts.c0mpute({ system: prepared.system, user: prepared.userCompact, maxTokens: Math.min(analystMaxTokens(), 3000) });
      const answer = r.text.trim();
      if (answer) return { answer, model: `c0mpute:${r.model}`, usage: { input_tokens: r.inputTokens, output_tokens: r.outputTokens }, costUsd: 0 };
      c0mputeError = new Error('c0mpute returned no text');
    } catch (e) {
      c0mputeError = e;
    }
    console.warn(`[analyst] c0mpute failed, falling back to Claude: ${(c0mputeError as Error).message}`);
  }
  if (!opts.apiKey) throw c0mputeError ?? new Error('no AI provider is configured');
  try {
    return await callAnalyst(opts.apiKey, opts.model, prepared, opts.fetchImpl);
  } catch (e) {
    // Say both failures: "anthropic http 401" alone hid that c0mpute was tried first.
    throw c0mputeError ? new Error(`c0mpute: ${(c0mputeError as Error).message}; claude: ${(e as Error).message}`) : e;
  }
}

