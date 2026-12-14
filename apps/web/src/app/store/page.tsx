import Link from 'next/link';
import { SiteFooter } from '@/components/site-footer';
import { AdUnit } from '@/components/ad-unit';
import Image from 'next/image';
import type { Metadata } from 'next';
import { ASTRA_TRADING_PLUGIN_ID, PLUGIN_CATALOG, type CatalogEntry } from '@b1dz/core';
import { createAdminSupabase, createServerSupabase } from '@/lib/supabase';
import { PUBLIC_COLUMNS, runPluginId, type UserStrategyRow } from '@/lib/user-strategies';
import { RunStrategyButton } from './build/run-button';
import { coinpayConfigured } from '@/lib/coinpay-client';
import { InstallButton } from './install-button';
import { SignOutForm } from '@/components/sign-out-form';
import { InboxBell } from '@/components/inbox-bell';
import backtestData from '@/data/strategy-backtests.json';
import {
  type BacktestStrategy,
  visibleHorizons,
  fmtReturnPct,
  fmtWinRate,
} from '@/lib/strategy-backtest-display';

export const metadata: Metadata = {
  title: 'b1dz Store — Plugin Marketplace',
  description: 'Browse and install DEX connectors, trading strategies and advisors for b1dz. Signals-only execution — authors never touch your keys.',
};
export const dynamic = 'force-dynamic';

const kindLabels: Record<string, string> = {
  connector: 'DEX Connector',
  strategy: 'Strategy',
  module: 'Advisor',
};

/** Where an installed module opens. Connectors and strategies run in the daemon and have no page. */
const moduleHref: Record<string, string> = {
  'agentic-advisor-finance': '/advisor',
  [ASTRA_TRADING_PLUGIN_ID]: '/astra-trading',
};

const statusStyles: Record<CatalogEntry['status'], string> = {
  ready: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  preview: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  'coming-soon': 'bg-zinc-500/10 text-zinc-400 border-zinc-600/30',
};

const statusLabels: Record<CatalogEntry['status'], string> = {
  ready: 'Ready',
  preview: 'Preview',
  'coming-soon': 'Coming soon',
};

function priceLabel(pricing: CatalogEntry['pricing']): string {
  if (pricing.model === 'free') return 'Free';
  if (pricing.model === 'subscription') return `$${pricing.usdPerMonth}/mo`;
  return `${pricing.bps / 100}% rev share`;
}

interface InstalledRow {
  plugin_id: string;
  status: string;
  paid_until: string | null;
}

// Backtest results published by ~/bin/backtest.js — a long-only replay of each
// strategy plugin's own buy/sell signals over a fixed crypto+equity basket.
const backtestResults = (backtestData.results ?? {}) as Record<string, BacktestStrategy>;
const backtestGeneratedAt = backtestData.generatedAt as string | undefined;

async function fetchInstalled(): Promise<Map<string, InstalledRow>> {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new Map();
  const { data } = await supabase
    .from('user_installed_plugins')
    .select('plugin_id, status, paid_until')
    .eq('user_id', user.id);
  const map = new Map<string, InstalledRow>();
  for (const r of (data ?? []) as InstalledRow[]) map.set(r.plugin_id, r);
  return map;
}

type CommunityStrategy = Omit<UserStrategyRow, 'user_id'>;

/** Strategies users built in /store/build and published. */
async function fetchCommunity(): Promise<CommunityStrategy[]> {
  try {
    const { data } = await createAdminSupabase()
      .from('user_strategies')
      .select(PUBLIC_COLUMNS)
      .eq('visibility', 'published')
      .order('published_at', { ascending: false })
      .limit(60);
    return (data ?? []) as CommunityStrategy[];
  } catch {
    return [];
  }
}

export default async function StorePage() {
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  const installed = user ? await fetchInstalled() : new Map<string, InstalledRow>();
  const cpOk = coinpayConfigured();
  const community = await fetchCommunity();

  const connectors = PLUGIN_CATALOG.filter((e) => e.manifest.kind === 'connector' && !e.manifest.capabilities.includes('asset:equity'));
  const equityConnectors = PLUGIN_CATALOG.filter((e) => e.manifest.kind === 'connector' && e.manifest.capabilities.includes('asset:equity'));
  const strategies = PLUGIN_CATALOG.filter((e) => e.manifest.kind === 'strategy');
  const advisors = PLUGIN_CATALOG.filter((e) => e.manifest.kind === 'module' && e.manifest.id !== ASTRA_TRADING_PLUGIN_ID);
  const astraTrading = PLUGIN_CATALOG.find((e) => e.manifest.id === ASTRA_TRADING_PLUGIN_ID)!;

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100">
      <nav className="flex items-center justify-between max-w-6xl mx-auto px-6 py-4">
        <Link href="/" className="flex items-center">
          <Image src="/logo.svg" alt="b1dz" width={200} height={64} />
        </Link>
        <div className="flex items-center gap-4">
          <Link href="/" className="text-sm text-zinc-400 hover:text-zinc-200 transition">Home</Link>
          <Link href="/store" className="text-sm text-orange-400 hover:text-orange-300 transition">Store</Link>
          {user ? (
            <>
              <Link href="/dashboard" className="text-sm text-zinc-400 hover:text-zinc-200 transition">Dashboard</Link>
              <Link href="/settings" className="text-sm text-zinc-400 hover:text-zinc-200 transition">Settings</Link>
              <span className="text-sm text-zinc-500">{user.email}</span>
              <InboxBell />
              <SignOutForm className="text-sm text-zinc-500 hover:text-zinc-300 transition" />
            </>
          ) : (
            <>
              <Link href="/login" className="text-sm text-zinc-400 hover:text-zinc-200 transition">Sign in</Link>
              <Link href="/signup" className="text-sm bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-black font-medium px-4 py-2 rounded-lg transition">Get started</Link>
            </>
          )}
        </div>
      </nav>

      <AdUnit />

      <section className="max-w-6xl mx-auto px-6 pt-16 pb-10 text-center">
        <h1 className="text-5xl md:text-6xl font-bold mb-4 leading-tight">
          <span className="bg-gradient-to-r from-orange-400 to-amber-500 bg-clip-text text-transparent">Plugin Store</span>
        </h1>
        <p className="text-xl text-zinc-400 max-w-2xl mx-auto">
          DEX connectors and trading strategies for the b1dz terminal. Signals-only — plugin authors never touch your keys.
        </p>
        {user && !cpOk && (
          <div className="mt-6 inline-block rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
            Operator note: Coinpay not configured — paid plugin purchases disabled until env vars land.
          </div>
        )}
      </section>

      <section id="research" className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="Trading Research" count={1} />
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
          <PluginCard entry={astraTrading} loggedIn={!!user} installed={installed.get(ASTRA_TRADING_PLUGIN_ID) ?? null} coinpayConfigured={cpOk} />
        </div>
      </section>

      <section id="advisors" className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="Advisors" count={advisors.length} />
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
          {advisors.map((e) => (
            <PluginCard key={e.manifest.id} entry={e} loggedIn={!!user} installed={installed.get(e.manifest.id) ?? null} coinpayConfigured={cpOk} />
          ))}
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="DEX Connectors" count={connectors.length} />
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
          {connectors.map((e) => (
            <PluginCard key={e.manifest.id} entry={e} loggedIn={!!user} installed={installed.get(e.manifest.id) ?? null} coinpayConfigured={cpOk} />
          ))}
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="Equity Trading Connectors" count={equityConnectors.length} />
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
          {equityConnectors.map((e) => (
            <PluginCard key={e.manifest.id} entry={e} loggedIn={!!user} installed={installed.get(e.manifest.id) ?? null} coinpayConfigured={cpOk} />
          ))}
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="Strategies" count={strategies.length} />
        <Link
          href="/store/build"
          className="mb-6 flex items-center justify-between rounded-xl border border-orange-500/30 bg-gradient-to-r from-orange-500/10 to-amber-500/5 px-6 py-4 hover:border-orange-500/50 transition"
        >
          <div>
            <div className="text-sm font-semibold text-orange-300">Build your own strategy →</div>
            <div className="text-xs text-zinc-400 mt-0.5">No code — describe it with the Trading Strategy Protocol and backtest instantly on crypto &amp; equities.</div>
          </div>
          <span className="text-2xl">🛠️</span>
        </Link>
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
          {strategies.map((e) => (
            <PluginCard key={e.manifest.id} entry={e} loggedIn={!!user} installed={installed.get(e.manifest.id) ?? null} coinpayConfigured={cpOk} backtest={backtestResults[e.manifest.id] ?? null} />
          ))}
        </div>
      </section>

      <section id="community" className="max-w-6xl mx-auto px-6 py-10">
        <SectionHeader title="Community strategies" count={community.length} />
        {community.length === 0 ? (
          <p className="text-sm text-zinc-400">
            None published yet. <Link href="/store/build" className="text-orange-400 hover:underline">Build one</Link> and be the first.
          </p>
        ) : (
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
            {community.map((s) => (
              <CommunityCard
                key={s.id}
                strategy={s}
                loggedIn={!!user}
                running={installed.get(runPluginId(s.id))?.status === 'active'}
              />
            ))}
          </div>
        )}
      </section>

      <SiteFooter />
    </main>
  );
}

function SectionHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between mb-6">
      <h2 className="text-2xl font-bold">
        <span className="bg-gradient-to-r from-orange-400 to-amber-500 bg-clip-text text-transparent">{title}</span>
      </h2>
      <span className="text-sm text-zinc-500">{count} listed</span>
    </div>
  );
}

function PluginCard({ entry, loggedIn, installed, coinpayConfigured: cpOk, backtest = null }: {
  entry: CatalogEntry;
  loggedIn: boolean;
  installed: InstalledRow | null;
  coinpayConfigured: boolean;
  backtest?: BacktestStrategy | null;
}) {
  const { manifest, status, pricing, tagline } = entry;
  return (
    <div id={manifest.id === 'kraken' ? 'kraken' : undefined} className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900 px-6 py-5 hover:border-orange-500/30 transition">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <div className="text-xs uppercase tracking-wider text-zinc-500 mb-1">
            {manifest.id === ASTRA_TRADING_PLUGIN_ID ? 'Trading Agents' : manifest.capabilities.includes('asset:equity') ? 'Equity Connector' : kindLabels[manifest.kind] ?? manifest.kind}
          </div>
          <h3 className="text-lg font-semibold text-zinc-100 leading-tight">{manifest.name}</h3>
          <div className="text-xs text-zinc-500 mt-1">by {manifest.author ?? 'unknown'} · v{manifest.version}</div>
        </div>
        <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider ${statusStyles[status]}`}>
          {statusLabels[status]}
        </span>
      </div>
      {tagline && <p className="text-sm text-zinc-300 mb-2">{tagline}</p>}
      {manifest.description && <p className="text-sm text-zinc-400 leading-relaxed mb-4">{manifest.description}</p>}
      {backtest && <BacktestSummary backtest={backtest} />}
      {moduleHref[manifest.id] && (
        <Link href={moduleHref[manifest.id]} className="mb-4 text-sm text-orange-400 hover:text-orange-300">
          Open {manifest.name} →
        </Link>
      )}
      <div className="mt-auto flex items-center justify-between pt-3 border-t border-zinc-800 gap-3">
        <div className="flex flex-wrap gap-1.5">
          {manifest.capabilities.slice(0, 3).map((c) => (
            <span key={c} className="rounded-md bg-zinc-950 border border-zinc-800 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
              {c}
            </span>
          ))}
        </div>
        <div className="flex flex-col items-end gap-2">
          <span className="text-sm font-semibold text-zinc-200 whitespace-nowrap">{priceLabel(pricing)}</span>
          {entry.trialDays && <span className="text-xs text-zinc-400">{entry.trialDays}-day free trial</span>}
          {manifest.id !== ASTRA_TRADING_PLUGIN_ID && <InstallButton entry={entry} loggedIn={loggedIn} installed={installed} coinpayConfigured={cpOk} returnTo={moduleHref[manifest.id]} />}
        </div>
      </div>
    </div>
  );
}

/**
 * Compact backtest readout for a strategy card. Shows return + win-rate across
 * the same horizons the daemon trades, from the latest ~/bin/backtest.js run.
 * Horizons with zero trades are hidden to keep the card tight.
 */
function CommunityCard({ strategy: s, loggedIn, running }: { strategy: CommunityStrategy; loggedIn: boolean; running: boolean }) {
  const kind = (s.definition.definition as { kind?: string } | undefined)?.kind;
  return (
    <div className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900 px-6 py-5 hover:border-orange-500/30 transition">
      <div className="mb-3">
        <div className="text-xs uppercase tracking-wider text-zinc-500 mb-1">Community strategy{kind ? ` · ${kind}` : ''}</div>
        <h3 className="text-lg font-semibold text-zinc-100 leading-tight">{s.name}</h3>
        <div className="text-xs text-zinc-500 mt-1">
          by {s.author_name ?? 'b1dz user'}
          {s.published_at ? ` · ${new Date(s.published_at).toLocaleDateString()}` : ''}
        </div>
      </div>
      {s.description && <p className="text-sm text-zinc-400 leading-relaxed mb-4">{s.description}</p>}
      {s.backtest && s.backtest.classes.length > 0 && (
        <div className="mb-4 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
            Backtest · {s.backtest.timeframe} · ${s.backtest.bankroll.toLocaleString()}
          </div>
          <table className="w-full text-[11px]">
            <tbody className="font-mono">
              {s.backtest.classes.map((c) => (
                <tr key={c.assetClass}>
                  <td className="text-left text-zinc-400 py-0.5">{c.assetClass === 'crypto' ? 'Crypto' : 'Equities'}</td>
                  <td className={`text-right py-0.5 ${c.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{fmtReturnPct(c.returnPct)}</td>
                  <td className="text-right text-zinc-300 py-0.5">{fmtWinRate(c.winRate)} win</td>
                  <td className="text-right text-zinc-500 py-0.5">{c.trades} trades</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1.5 text-[10px] text-zinc-600 leading-snug">Rerun by b1dz at publish time. Excludes fees/slippage. Not financial advice.</p>
        </div>
      )}
      <div className="mt-auto flex items-center justify-between pt-3 border-t border-zinc-800 gap-3">
        <div className="flex flex-wrap gap-1.5">
          {s.asset_classes.map((c) => (
            <span key={c} className="rounded-md bg-zinc-950 border border-zinc-800 px-2 py-0.5 text-[10px] font-mono text-zinc-400">{c}</span>
          ))}
        </div>
        <div className="flex flex-col items-end gap-2">
          {loggedIn && <RunStrategyButton strategyId={s.id} initialRunning={running} compact />}
          <Link href={`/store/build?id=${s.id}`} className="text-xs text-orange-400 hover:text-orange-300 whitespace-nowrap">
            Open in builder →
          </Link>
        </div>
      </div>
    </div>
  );
}

function BacktestSummary({ backtest }: { backtest: BacktestStrategy }) {
  const rows = visibleHorizons(backtest);
  if (rows.length === 0) return null;
  const generated = backtestGeneratedAt ? new Date(backtestGeneratedAt).toLocaleDateString() : null;

  return (
    <div className="mb-4 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
      <div className="flex items-baseline justify-between mb-1.5">
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">Backtest · signals replay</span>
        {generated && <span className="text-[10px] text-zinc-600">{generated}</span>}
      </div>
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-zinc-500">
            <th className="text-left font-normal pb-1">Window</th>
            <th className="text-right font-normal pb-1">Return</th>
            <th className="text-right font-normal pb-1">Win</th>
            <th className="text-right font-normal pb-1">Trades</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.map((h) => (
            <tr key={h.label}>
              <td className="text-left text-zinc-400 py-0.5">{h.label}</td>
              <td className={`text-right py-0.5 ${h.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{fmtReturnPct(h.returnPct)}</td>
              <td className="text-right text-zinc-300 py-0.5">{fmtWinRate(h.winRate)}</td>
              <td className="text-right text-zinc-500 py-0.5">{h.trades}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[10px] text-zinc-600 leading-snug">
        Long-only replay of this plugin&apos;s own signals over a fixed basket. Excludes fees/slippage. Not financial advice.
      </p>
    </div>
  );
}
