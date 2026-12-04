import Link from 'next/link';
import Image from 'next/image';
import type { Metadata } from 'next';
import { PLUGIN_CATALOG } from '@b1dz/core';
import { SiteFooter } from '@/components/site-footer';
import { ADVISOR_PLUGIN_ID, advisorStatus } from '@/lib/advisor';
import { coinpayConfigured } from '@/lib/coinpay-client';
import { createAdminSupabase, createServerSupabase } from '@/lib/supabase';
import { InstallButton } from '../store/install-button';
import { AdvisorPanel } from './advisor-panel';
import { InboxBell } from '@/components/inbox-bell';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Agentic Advisor: Finance on b1dz',
  description:
    'Cash flow, runway, P&L, spend and forecast answers from your own figures and your b1dz trading account. A paid b1dz plugin running on open models on the c0mpute network.',
  alternates: { canonical: '/advisor' },
};

interface InstalledRow {
  plugin_id: string;
  status: string;
  paid_until: string | null;
}

export default async function AdvisorPage() {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
  const entry = PLUGIN_CATALOG.find((e) => e.manifest.id === ADVISOR_PLUGIN_ID)!;
  const status = await advisorStatus(createAdminSupabase(), user?.id ?? null);
  let installed: InstalledRow | null = null;
  if (user) {
    const { data } = await supabase.from('user_installed_plugins').select('plugin_id, status, paid_until').eq('user_id', user.id).eq('plugin_id', ADVISOR_PLUGIN_ID).maybeSingle();
    installed = (data as InstalledRow | null) ?? null;
  }
  const price = entry.pricing.model === 'subscription' ? entry.pricing.usdPerMonth : 0;

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100">
      <nav className="flex items-center justify-between border-b border-zinc-800 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2">
          <Image src="/logo.svg" alt="b1dz" width={24} height={24} />
          <span className="text-base font-bold bg-gradient-to-r from-orange-400 to-amber-500 bg-clip-text text-transparent">b1dz</span>
        </Link>
        <div className="flex items-center gap-4 text-sm text-zinc-400">
          <Link href="/store" className="hover:text-zinc-200">store</Link>
          <Link href="/terminal" className="hover:text-zinc-200">terminal</Link>
          {user ? <Link href="/settings" className="hover:text-zinc-200">settings</Link> : <Link href="/login?next=/advisor" className="hover:text-zinc-200">sign in</Link>}
          {user && <InboxBell />}
        </div>
      </nav>

      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        <div className="text-xs uppercase tracking-wider text-zinc-500">Paid plugin · ${price}/mo</div>
        <h1 className="mt-1 text-3xl font-bold">{entry.manifest.name}</h1>
        <p className="mt-2 max-w-2xl text-zinc-400">
          Finance questions answered from your own figures: paste numbers or a CSV, or include your b1dz trading account. Every answer shows its
          arithmetic and checks the data before it concludes. Answers come from open models on the{' '}
          <a href="https://c0mpute.com/advisor/finance?ref=profullstack" className="text-orange-400 hover:underline" rel="noopener">c0mpute</a> network.
        </p>

        {status.access.ok ? (
          <p className="mt-4 text-sm text-emerald-300">
            {status.access.admin ? 'Active (admin access).' : `Active until ${new Date(status.access.paidUntil!).toLocaleDateString('en-US', { timeZone: 'UTC' })}.`}
          </p>
        ) : (
          <div className="mt-6 flex flex-wrap items-center gap-4 rounded-xl border border-orange-500/30 bg-orange-500/5 px-5 py-4">
            <div className="flex-1 text-sm text-zinc-300">
              <span className="font-semibold text-zinc-100">${price} a month</span>, paid in crypto or PayPal through CoinPay. One payment buys 30 days; nothing
              renews by itself.
            </div>
            <InstallButton entry={entry} loggedIn={!!user} installed={installed} coinpayConfigured={coinpayConfigured()} />
          </div>
        )}

        <AdvisorPanel commands={status.commands} active={status.access.ok} signedIn={!!user} allowance={status.allowance} />

        <section className="mt-10">
          <h2 className="text-lg font-semibold">Commands</h2>
          <table className="mt-3 w-full text-left text-sm">
            <tbody>
              {status.commands.map((c) => (
                <tr key={c.name} className="border-t border-zinc-800 align-top">
                  <td className="whitespace-nowrap py-2 pr-4 font-mono text-orange-300">{c.usage}</td>
                  <td className="py-2 text-zinc-400">{c.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-4 text-sm text-zinc-500">
            Also from the CLI (<code className="text-zinc-300">b1dz advisor &quot;/runway cash 120000, burn 15000 a month&quot;</code>), the b1dz MCP server
            (<code className="text-zinc-300">advisor_ask</code>) and <code className="text-zinc-300">POST /api/advisor/finance</code>. The commands are the
            open-source{' '}
            <a href="https://github.com/profullstack/agentic-advisor-finance" className="text-orange-400 hover:underline" rel="noopener">agentic-advisor-finance</a>{' '}
            prompt files.
          </p>
          <p className="mt-2 text-sm text-zinc-500">
            Your data: what you paste, and the account snapshot when you tick the box, is sent to the model that answers. Paste a summary for numbers you
            would rather not share. Analysis, not financial, tax or legal advice.
          </p>
        </section>
      </div>
      <SiteFooter />
    </main>
  );
}
