/**
 * `b1dz redeem <code>`            redeem a credit code for Pro days
 * `b1dz invites`                  quota, invites sent, Pro-day balance, referral link
 * `b1dz invites create [note]`    create an invite (the link is printed once)
 * `b1dz pro`                      plan, analyst allowance, prices
 * `b1dz analyst <question>`       ask the AI analyst
 * `b1dz advisor [command]`        Agentic Advisor: Finance (paid plugin): list or run a command
 *
 * Calls the hosted API with the stored session (see auth.ts).
 */
import { loadCredentials } from './auth.js';

function base(): string {
  return (process.env.B1DZ_API_URL || 'https://b1dz.com').replace(/\/$/, '');
}

async function call(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: Record<string, any> }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const c = loadCredentials();
  if (!c) {
    console.error('not signed in — run `b1dz login` first');
    process.exit(1);
  }
  const res = await fetch(`${base()}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${c.accessToken}` },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (res.status === 401) {
    console.error('session expired — run `b1dz login` again');
    process.exit(1);
  }
  return { ok: res.ok, status: res.status, body };
}

export async function redeem(args: string[]) {
  const code = args.join(' ').trim();
  if (!code) {
    console.error('usage: b1dz redeem <CR-XXXX-XXXX-XXXX-XXXX>');
    process.exit(1);
  }
  const r = await call('/api/credits/redeem', { method: 'POST', body: JSON.stringify({ code }) });
  if (!r.ok) {
    console.error(`✗ ${r.body.error ?? `redeem failed (${r.status})`}`);
    process.exit(1);
  }
  console.log(`✓ redeemed ${r.body.amount} Pro days — balance ${r.body.balance}`);
}

export async function invites(args: string[]) {
  if (args[0] === 'create') {
    const r = await call('/api/invites', { method: 'POST', body: JSON.stringify({ note: args.slice(1).join(' ') }) });
    if (!r.ok) {
      console.error(`✗ ${r.body.error ?? `could not create an invite (${r.status})`}`);
      process.exit(1);
    }
    console.log(`✓ invite ${r.body.code}`);
    console.log(`  ${r.body.url}`);
    console.log('  (shown once; send it to the person you are inviting)');
    return;
  }
  const r = await call('/api/invites');
  if (!r.ok) {
    console.error(`✗ ${r.body.error ?? `could not load invites (${r.status})`}`);
    process.exit(1);
  }
  const o = r.body;
  console.log(`Invites left: ${o.quota.left}/${o.quota.total}   Pro days: ${o.proDays}`);
  if (!o.canInvite && o.blockedReason) console.log(`  ${o.blockedReason}`);
  for (const i of o.invites as Array<{ note: string; status: string; bonus?: string; createdAt: number }>) {
    const when = new Date(i.createdAt).toISOString().slice(0, 10);
    console.log(`  ${when}  ${i.status.padEnd(8)} ${i.bonus ? `bonus ${i.bonus}  ` : ''}${i.note}`);
  }
  console.log(`Referral link: ${o.affiliateUrl}`);
}

export async function pro() {
  const r = await call('/api/billing/status');
  if (!r.ok) {
    console.error(`✗ ${r.body.error ?? `could not load your plan (${r.status})`}`);
    process.exit(1);
  }
  const s = r.body;
  const day = (v: string | null) => (v ? v.slice(0, 10) : '');
  if (s.tier === 'pro') console.log(s.via === 'pass' ? `Plan: Pro (Profullstack Pass until ${day(s.passUntil)})` : `Plan: Pro until ${day(s.proUntil)}`);
  else console.log('Plan: Free');
  const a = s.analyst;
  console.log(`AI analyst: $${Number(a.monthCostUsd).toFixed(2)} of $${Number(a.monthCapUsd).toFixed(2)} used this month${a.dailyQueries != null ? `, ${a.todayQueries}/${a.dailyQueries} questions today` : ''}`);
  if (s.agentCreditUsd > 0) console.log(`Agent credit: $${Number(s.agentCreditUsd).toFixed(2)}`);
  const f = s.prices.founding;
  if (f?.active && s.prices.regular) {
    const ends = String(f.endsAt).slice(0, 10);
    console.log(`Pro, founding member price (${f.discountPct}% off until ${ends}): $${s.prices.pro30} for 30 days (regular $${s.prices.regular.pro30}), $${s.prices.pro365} for 365 days (regular $${s.prices.regular.pro365}): ${base()}/pricing`);
  } else {
    console.log(`Pro: $${s.prices.pro30} for 30 days, $${s.prices.pro365} for 365 days: ${base()}/pricing`);
  }
}

export async function analyst(args: string[]) {
  const question = args.join(' ').trim();
  if (!question) {
    console.error('usage: b1dz analyst <question>');
    process.exit(1);
  }
  const r = await call('/api/research/analyst', { method: 'POST', body: JSON.stringify({ question }) });
  if (!r.ok) {
    console.error(`✗ ${r.body.error ?? `the analyst failed (${r.status})`}`);
    process.exit(1);
  }
  console.log(r.body.answer);
  const src = (r.body.sources ?? []) as Array<{ title: string; source: string; asOf?: string }>;
  if (src.length) console.log(`\nFrom: ${src.map((x) => `${x.title} (${x.source}${x.asOf ? `, ${x.asOf}` : ''})`).join('; ')}`);
}

/** stdin when something is piped in (a CSV), else nothing. */
async function pipedInput(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8').trim();
}

/**
 * `b1dz advisor`                          the commands and whether the plugin is active
 * `b1dz advisor "/runway cash 120000"`    run one (a line with no slash command is /analyze)
 * `b1dz advisor "/spend" < bank.csv`      figures from a file
 * `--account` adds your b1dz trading P&L, balances and recent trades.
 */
export async function advisor(args: string[]) {
  const includeAccount = args.includes('--account');
  const line = args.filter((a) => a !== '--account').join(' ').trim();
  if (!line || line === 'list' || line === 'help') {
    const r = await call('/api/advisor/finance');
    if (!r.ok) {
      console.error(`✗ ${r.body.error ?? `could not read the advisor (${r.status})`}`);
      process.exit(1);
    }
    console.log('Agentic Advisor: Finance (paid plugin, b1dz.com/store)');
    const access = r.body.access ?? {};
    console.log(access.ok ? `Active${access.paidUntil ? ` until ${String(access.paidUntil).slice(0, 10)}` : ''}${r.body.allowance ? `, ${r.body.allowance.todayQueries}/${r.body.allowance.dailyQueries} answers today` : ''}` : 'Not active: buy it at https://b1dz.com/store#advisors');
    console.log('');
    for (const c of (r.body.commands ?? []) as Array<{ usage: string; description: string }>) console.log(`  ${c.usage.padEnd(34)} ${c.description}`);
    console.log('\nusage: b1dz advisor "/runway cash 120000, burn 15000 a month" [--account] [< figures.csv]');
    return;
  }
  const data = await pipedInput();
  const r = await call('/api/advisor/finance', { method: 'POST', body: JSON.stringify({ command: line, data: data || undefined, includeAccount }) });
  if (!r.ok) {
    console.error(`✗ ${r.body.error ?? `the advisor failed (${r.status})`}`);
    if (r.status === 402) console.error('  https://b1dz.com/store#advisors');
    process.exit(1);
  }
  console.log(r.body.answer);
}
