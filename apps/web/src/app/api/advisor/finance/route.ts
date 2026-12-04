import type { NextRequest } from 'next/server';
import { advisorDeps, advisorStatus, askAdvisor } from '@/lib/advisor';
import { researchPrincipal } from '@/lib/research-auth';
import { createAdminSupabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * Agentic Advisor: Finance, the paid store plugin (agentic-advisor-finance).
 *
 * GET  /api/advisor/finance
 *   The commands, and for a signed-in caller whether the plugin is active and
 *   how many answers they have used today. Public: the command list needs no account.
 *
 * POST /api/advisor/finance  { command: string, data?: string, includeAccount?: boolean }
 *   Runs one command (/analyze, /cashflow, /runway, /pnl, /spend, /forecast;
 *   a line with no slash command is /analyze) on c0mpute, with OpenAI and
 *   Claude as fallbacks. `data` is pasted figures or CSV; `includeAccount`
 *   adds the caller's b1dz trading P&L, balances and recent trades.
 *   Auth: a session, a Supabase bearer (CLI), or a b1dz_agent_ token; an
 *   agent uses its owner's subscription.
 *
 * 400 bad command · 401 not signed in · 402 plugin not bought or expired ·
 * 429 daily limit · 502 no provider answered.
 */
export async function GET(req: NextRequest) {
  const caller = await researchPrincipal(req);
  const status = await advisorStatus(createAdminSupabase(), caller.kind === 'anon' ? null : caller.userId);
  return Response.json(status, { headers: NO_STORE });
}

export async function POST(req: NextRequest) {
  const caller = await researchPrincipal(req);
  if (caller.kind === 'anon') {
    return Response.json({ error: 'unauthorized: sign in, or send Authorization: Bearer <b1dz_agent_ token>' }, { status: 401, headers: NO_STORE });
  }
  const body = (await req.json().catch(() => ({}))) as { command?: unknown; data?: unknown; includeAccount?: unknown };
  const out = await askAdvisor(caller.userId, body, advisorDeps(createAdminSupabase()));
  return Response.json(out.body, { status: out.status, headers: NO_STORE });
}
