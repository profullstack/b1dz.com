/**
 * POST /api/strategies/generate
 *
 * AI-drafts a TSP strategy for the builder wizard from a few inputs (niches,
 * goal) + four 1–10 knobs. Auth-gated and rate-limited per user — it runs
 * on c0mpute with the operator's key, so we guard against the shared-key abuse trap.
 *
 * Body: { niches?: string, goal?: string, knobs: { risk, horizon, frequency, assetFocus } }
 * Returns: { definition: <TSP doc>, description: string }
 */
import type { NextRequest } from 'next/server';
import { authenticate, unauthorized } from '@/lib/api-auth';
import {
  generateStrategy,
  isProviderUnavailable,
  isStrategyAiConfigured,
  type FetchLike,
  type GenerateInput,
} from '@/lib/strategy-ai';

export const maxDuration = 300;

// Crude in-memory per-user limiter. Good enough for a single instance; swap for
// a shared store if this runs multi-replica.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 8;
const hits = new Map<string, number[]>();

function rateLimited(userId: string): boolean {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(userId, recent);
    return true;
  }
  recent.push(now);
  hits.set(userId, recent);
  return false;
}

interface GenerateBody {
  niches?: string;
  goal?: string;
  knobs?: Partial<GenerateInput['knobs']>;
}

export async function POST(req: NextRequest) {
  const auth = await authenticate(req);
  if (!auth) return unauthorized();

  if (!isStrategyAiConfigured()) {
    return Response.json({ error: 'AI generation is not configured on this server.' }, { status: 503 });
  }

  if (rateLimited(auth.userId)) {
    return Response.json({ error: 'Too many generations — wait a moment and try again.' }, { status: 429 });
  }

  const body = (await req.json().catch(() => ({}))) as GenerateBody;
  const k = body.knobs ?? {};
  const input: GenerateInput = {
    niches: String(body.niches ?? '').slice(0, 300),
    goal: String(body.goal ?? '').slice(0, 300),
    knobs: {
      risk: Number(k.risk ?? 5),
      horizon: Number(k.horizon ?? 5),
      frequency: Number(k.frequency ?? 5),
      assetFocus: Number(k.assetFocus ?? 5),
    },
  };

  try {
    const result = await generateStrategy(input, {
      fetchImpl: globalThis.fetch as unknown as FetchLike,
    });
    return Response.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    // Say so plainly instead of dumping provider JSON.
    if (isProviderUnavailable(msg)) {
      return Response.json(
        { error: 'The c0mpute network could not answer right now. Try again later, or build the strategy by hand.' },
        { status: 503 },
      );
    }
    return Response.json({ error: msg }, { status: 502 });
  }
}
