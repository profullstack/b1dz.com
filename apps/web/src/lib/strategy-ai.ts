/**
 * AI strategy generation for the builder wizard.
 *
 * Turns a few plain-language inputs (niches, goal) plus four 1–10 knobs into a
 * valid TSP (Trading Strategy Protocol) document + a human description, by
 * prompting c0mpute, the only provider (house rule: no paid fallback). The model picks a template or composes
 * rules; we then validate + compile the result and, if it's malformed, do one
 * repair round.
 *
 * What comes back is a draft: it is validated and compiled here, and nothing
 * runs or trades until the user saves it in the wizard.
 *
 * Dep-free, with `fetch` injected so tests can stub it.
 *
 * Structured outputs (json_schema) can't constrain the TSP condition grammar —
 * it's recursive (and/or/not → condition), which json-schema strict mode
 * rejects — so we prompt for JSON, extract it, and verify with tsp.compile.
 */
import { tsp } from '@b1dz/source-strategies';

/** Tried in order; C0MPUTE_MODELS overrides. */
const DEFAULT_MODELS = 'eriktonon/qwen3.8-uncensored:9b,devstral:24b';

export interface Knobs {
  /** 1 = conservative … 10 = extreme/aggressive */
  risk: number;
  /** 1 = scalp/short … 10 = long/position */
  horizon: number;
  /** 1 = rare, high-conviction … 10 = very frequent */
  frequency: number;
  /** 1 = equities-tuned … 10 = crypto-tuned */
  assetFocus: number;
}

export interface GenerateInput {
  niches: string;
  goal: string;
  knobs: Knobs;
}

export interface GeneratedStrategy {
  definition: unknown; // a validated TSP document
  description: string;
}

/** Minimal fetch shape so this module needs no DOM/node typings. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const clamp10 = (n: number): number => Math.max(1, Math.min(10, Math.round(Number(n) || 1)));

const SYSTEM_PROMPT = `You design trading strategies as TSP (Trading Strategy Protocol) v0.1 documents — declarative JSON, never code. Output ONLY a single JSON object, no prose, of the form:
{"definition": <TSP document>, "description": "<1-2 sentence plain-English summary>"}

A TSP document:
{"tsp":"0.1","id":"<kebab-slug>","name":"<Name>","assetClasses":["crypto","equity"],"definition": <body>}

The body is one of:
- TEMPLATE: {"kind":"template","template":"mean-reversion"|"breakout"|"trend-continuation","params":{...}}
  - mean-reversion params: period (default 14), oversold (30), overbought (70)
  - breakout params: lookback (20)
  - trend-continuation params: fast (12), slow (26)
- RULES: {"kind":"rules","indicators":{"<name>":{"fn":"rsi"|"ema"|"sma"|"macdHist","period":<n>}},"rules":[{"when":<cond>,"signal":{"side":"buy"|"sell","strength":0..1,"reason":"<text>"}}]}
  rsi needs no period (defaults 14) but may set one; ema/sma require period; macdHist takes no period.
  A condition is a comparison {"gt"|"gte"|"lt"|"lte"|"eq"|"neq":[A,B]} where A/B are a number, the literal "price", or a declared indicator name; or a boolean {"and":[...]}, {"or":[...]}, {"not":<cond>}. First matching rule wins.

Strategies are signals-only and long-only when backtested. Choose template vs rules based on the request.`;

function buildUserPrompt(input: GenerateInput): string {
  const k = input.knobs;
  return [
    `Design a strategy for these niches/themes: ${input.niches || 'general markets'}.`,
    `Investment goal: ${input.goal || 'balanced growth'}.`,
    `Tune to these knobs (1 = mild, 10 = extreme):`,
    `- Risk/aggressiveness ${clamp10(k.risk)}/10 — higher loosens thresholds (e.g. RSI 40/60 vs 20/80) and stronger signals.`,
    `- Time horizon ${clamp10(k.horizon)}/10 — higher uses longer indicator periods (slower EMAs, longer lookbacks).`,
    `- Trade frequency ${clamp10(k.frequency)}/10 — higher means looser entry conditions and more trades.`,
    `- Asset focus ${clamp10(k.assetFocus)}/10 — 1 = tune for equities (steadier, trend-following), 10 = tune for crypto (volatile, faster mean-reversion/breakout). Set assetClasses to match the lean.`,
    `Return only the JSON object described in the system prompt.`,
  ].join('\n');
}

function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

type Turn = { role: 'user' | 'assistant'; content: string };

/** c0mpute, through Infernet's OpenAI-shaped endpoint. Peer nodes only. */
async function callC0mpute(model: string, fetchImpl: FetchLike, messages: Turn[]): Promise<string> {
  const res = await fetchImpl('https://infernetprotocol.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.C0MPUTE_API_KEY}` },
    body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages], p2p_only: true }),
    signal: AbortSignal.timeout(Number(process.env.C0MPUTE_TIMEOUT_MS) || 90_000),
  });
  if (!res.ok) throw new Error(`c0mpute http ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = JSON.parse(await res.text()) as { choices?: { message?: { content?: string | null } }[] };
  return (body.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
}

export const isStrategyAiConfigured = (): boolean =>
  !!process.env.C0MPUTE_API_KEY && !/^(1|true|yes|on)$/i.test(process.env.C0MPUTE_DISABLED ?? '');

/** Errors that mean "the network cannot answer right now", not "the model wrote a bad document". */
export const isProviderUnavailable = (msg: string): boolean => /c0mpute http|timed? ?out|aborted|fetch failed/i.test(msg);

type Complete = (messages: Turn[]) => Promise<string>;

async function draftAndValidate(input: GenerateInput, complete: Complete): Promise<GeneratedStrategy> {
  const messages: Turn[] = [
    { role: 'user', content: buildUserPrompt(input) },
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await complete(messages);
    const parsed = extractJson(text) as { definition?: unknown; description?: unknown } | null;
    const definition = parsed?.definition;
    const validation = tsp.validateDefinition(definition);

    if (validation.ok) {
      try {
        tsp.compile(definition); // belt-and-suspenders: ensure it actually runs
      } catch (e) {
        if (attempt === 1) throw new Error(`AI produced an uncompilable strategy: ${(e as Error).message}`, { cause: e });
        messages.push({ role: 'assistant', content: text });
        messages.push({ role: 'user', content: `That failed to compile: ${(e as Error).message}. Return corrected JSON only.` });
        continue;
      }
      const description = typeof parsed?.description === 'string' ? parsed.description : '';
      return { definition, description };
    }

    if (attempt === 1) {
      throw new Error(`AI produced an invalid strategy: ${validation.errors.slice(0, 3).join('; ')}`);
    }
    messages.push({ role: 'assistant', content: text });
    messages.push({
      role: 'user',
      content: `That document was invalid:\n - ${validation.errors.join('\n - ')}\nReturn corrected JSON only.`,
    });
  }

  throw new Error('AI generation failed.');
}

/**
 * Generate a validated TSP strategy from wizard inputs. Each c0mpute model gets
 * a draft and one repair round; any failure, a bad document included, moves on
 * to the next. Throws the last error when none yields a valid document.
 */
export async function generateStrategy(input: GenerateInput, opts: { fetchImpl: FetchLike }): Promise<GeneratedStrategy> {
  if (!isStrategyAiConfigured()) throw new Error('AI generation is not configured (missing C0MPUTE_API_KEY).');
  let last: unknown = new Error('AI generation failed.');
  for (const model of (process.env.C0MPUTE_MODELS || DEFAULT_MODELS).split(',').map((m) => m.trim()).filter(Boolean)) {
    try {
      return await draftAndValidate(input, (m) => callC0mpute(model, opts.fetchImpl, m));
    } catch (e) {
      last = e;
      console.warn(`[strategy-ai] ${model} failed: ${(e as Error).message}`);
    }
  }
  throw last;
}
