import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import rehypeSlug from 'rehype-slug';
import remarkGfm from 'remark-gfm';
import { ASTRA_TRADING_PLUGIN_ID, PLUGIN_CATALOG } from '@b1dz/core/catalog';
import { InboxBell } from '@/components/inbox-bell';
import { astraWaiverUntil, getAstraOffer } from '@/lib/astra-offer';
import { AstraAlertSettings } from './alert-settings';
import { SiteFooter } from '@/components/site-footer';
import { createServerSupabase } from '@/lib/supabase';
import { coinpayConfigured } from '@/lib/coinpay-client';
import {
  ASTRA_ARCHIVE, ASTRA_FORK, ASTRA_LEARNING_PATH, ASTRA_TRADING_PATH,
  astraImageSource, astraLessonHref, astraLessonLink, astraSourceHref,
  getAstraInstall, hasAstraAccess, isAstraLesson, readAstraLesson,
} from '@/lib/astra-trading';
import { InstallButton } from '../store/install-button';
import { AstraBacktests } from './backtests';
import { BrokerAutomation } from './broker-automation';
import { AstraPaperDesk } from './paper-desk';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Astra Trading on b1dz',
  description: 'Run automated BTC and ETH paper trading agents with Kraken prices, portfolio tracking and activity alerts in b1dz.',
  alternates: { canonical: ASTRA_TRADING_PATH },
};

const entry = PLUGIN_CATALOG.find(({ manifest }) => manifest.id === ASTRA_TRADING_PLUGIN_ID)!;
const price = entry.pricing.model === 'subscription' ? entry.pricing.usdPerMonth : 0;
const backtestHref = `${ASTRA_TRADING_PATH}?view=backtests`;
const paperHref = `${ASTRA_TRADING_PATH}?view=paper`;
const linkClass = 'text-orange-400 hover:text-orange-300 hover:underline';
const navigation = [
  ['Learning map', astraLessonHref(ASTRA_LEARNING_PATH)],
  ['30-day plan', astraLessonHref('learning-map/30-day-plan.md')],
  ['Foundations', astraLessonHref('foundations/README.md')],
  ['Strategies', astraLessonHref('strategies/README.md')],
  ['Backtests', backtestHref],
  ['Paper strategies', paperHref],
  ['Risk management', astraLessonHref('risk/README.md')],
  ['Research workflows', astraLessonHref('astra/README.md')],
  ['On-chain research', astraLessonHref('onchain/README.md')],
] as const;

export default async function AstraTradingPage({ searchParams }: {
  searchParams: Promise<{ lesson?: string | string[]; view?: string | string[] }>;
}) {
  const query = await searchParams;
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  const installed = user ? await getAstraInstall(supabase, user.id) : null;
  const [offer, waiver] = user ? await Promise.all([
    getAstraOffer(user.id, !!installed).catch(() => null),
    astraWaiverUntil(user.id).catch(() => null),
  ]) : [null, null];
  const waived = !!waiver;
  const hasAccess = hasAstraAccess(installed) || waived;
  const lesson = typeof query.lesson === 'string' ? query.lesson : ASTRA_LEARNING_PATH;
  const showBacktests = query.view === 'backtests';
  const showPaper = query.view === 'paper' || (!query.lesson && !query.view);
  const activeHref = showPaper ? paperHref : showBacktests ? backtestHref : astraLessonHref(lesson);
  const returnTo = showPaper ? paperHref : ASTRA_TRADING_PATH;

  if (hasAccess && !showBacktests && !showPaper && !isAstraLesson(lesson)) notFound();

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <nav className="flex items-center justify-between gap-4 text-sm" aria-label="b1dz">
          <Link href="/" className="font-bold text-orange-400">b1dz</Link>
          <div className="flex items-center gap-5">
            {user && <InboxBell />}
            <Link href="/store#research" className={linkClass}>Plugin Store</Link>
            {!user && <Link href={`/login?next=${encodeURIComponent(returnTo)}`} className={linkClass}>Sign in</Link>}
          </div>
        </nav>

        <header className="mt-10">
          <h1 className="text-3xl font-bold sm:text-4xl">{entry.manifest.name}</h1>
          <p className="mt-3 max-w-2xl text-zinc-300">{entry.manifest.description}</p>
          <div className="squircle mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3">
            <p className="text-sm text-zinc-300">
              <strong className="text-zinc-100">
                {offer === 'newsletter' ? `${entry.trialDays}-day free trial. Monthly fee waived with an active newsletter subscription.`
                  : !user && process.env.ASTRA_OFFER_EXPERIMENT === '1' ? `${entry.trialDays}-day free trial` : `${entry.trialDays}-day free trial, then $${price}/month`}
              </strong>
              <span className="mt-1 block">
                {offer === 'newsletter' ? `Standard price is $${price}/month without the waiver. No automatic charges.`
                  : 'Start without payment details. Renew through CoinPay to continue after the trial.'}
              </span>
            </p>
            {waived ? <span className="text-sm font-medium text-emerald-300">Newsletter access active</span>
              : <InstallButton entry={entry} loggedIn={!!user} installed={installed} coinpayConfigured={coinpayConfigured()} returnTo={returnTo} />}
          </div>
        </header>

        {user && (offer === 'newsletter' || hasAccess) && (
          <AstraAlertSettings newsletter={offer === 'newsletter'} waived={waived} alerts={hasAccess} />
        )}

        {hasAccess ? (
          <section className="mt-8" aria-label="Astra Trading library">
            <nav aria-label="Astra Trading topics" className="flex flex-wrap gap-2 border-b border-zinc-800 pb-5">
              {navigation.map(([label, href]) => {
                const active = href === activeHref;
                return <Link key={href} href={href} aria-current={active ? 'page' : undefined} className={`rounded-lg border px-3 py-2 text-sm ${active ? 'border-orange-500/50 bg-orange-500/10 text-orange-200' : 'border-zinc-800 text-zinc-300 hover:border-zinc-500'}`}>{label}</Link>;
              })}
            </nav>
            {showPaper ? <AstraPaperDesk /> : showBacktests ? <AstraBacktests /> : <AstraLesson lesson={lesson} />}
          </section>
        ) : showPaper && <p className="mt-6 text-sm text-zinc-400">{installed ? 'Renew access to enable paper strategies.' : 'Start your trial to enable paper strategies.'}</p>}

        {user && (installed || hasAccess) && showPaper && <BrokerAutomation access={hasAccess} />}

        <footer className="mt-10 space-y-2 border-t border-zinc-800 pt-4 text-sm text-zinc-400">
          <p>For education and research. Simulated results do not predict live performance.</p>
          <p>
            Based on <a href="https://github.com/maxdeg0/awesome-astra-trading" className={linkClass}>Awesome Astra Trading by @MAXdeg0</a> and materials credited to RitOnchain.
            b1dz adds in-app navigation and synthetic backtest summaries. See the{' '}
            <a href={ASTRA_FORK} className={linkClass}>public fork</a> and{' '}
            <a href={astraSourceHref('LICENSE')} className={linkClass}>MIT and CC BY 4.0 license notices</a>.
          </p>
        </footer>
      </div>
      <SiteFooter />
    </main>
  );
}

async function AstraLesson({ lesson }: { lesson: string }) {
  const source = await readAstraLesson(lesson).catch(() => null);
  if (source === null) {
    return <p className="mt-6 text-zinc-300">The lesson is temporarily unavailable. <a href={astraSourceHref(lesson)} className={linkClass}>View it in the fork</a>.</p>;
  }

  return (
    <article className="mt-6 min-w-0 space-y-4 break-words text-zinc-300 leading-relaxed [&_a]:text-orange-400 [&_a:hover]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-zinc-600 [&_blockquote]:pl-4 [&_code]:font-mono [&_h2]:mt-7 [&_h2]:text-2xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:text-xl [&_h3]:font-semibold [&_h4]:mt-4 [&_h4]:font-semibold [&_li_p]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-zinc-900 [&_pre]:p-4 [&_pre]:text-sm [&_td]:border-b [&_td]:border-zinc-800 [&_td]:p-2 [&_th]:border-b [&_th]:border-zinc-700 [&_th]:p-2 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-6">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSlug, { prefix: 'lesson-' }]]}
        urlTransform={(url) => defaultUrlTransform(astraLessonLink(url, lesson))}
        components={{
          h1: ({ node: _node, ...props }) => <h2 {...props} />,
          table: ({ node: _node, ...props }) => <div className="overflow-x-auto"><table {...props} /></div>,
          img: ({ src, alt }) => {
            const image = typeof src === 'string' ? astraImageSource(src) : undefined;
            return image ? <img src={image} alt={alt ?? ''} className="h-auto max-w-full" /> : <span>{alt}</span>;
          },
        }}
      >
        {source}
      </Markdown>
      <p className="text-sm"><a href={astraSourceHref(lesson)}>View lesson source</a> · <a href={ASTRA_ARCHIVE}>Download the course and scripts</a></p>
    </article>
  );
}
