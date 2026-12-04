'use client';

/**
 * The Agentic Advisor: Finance box on /advisor: pick a command, add figures or
 * a CSV, optionally include the b1dz account snapshot, and read the answer
 * (POST /api/advisor/finance). Disabled until the plugin is bought.
 */
import { useState } from 'react';

interface Command {
  name: string;
  description: string;
  argumentHint: string;
  usage: string;
}
interface Allowance {
  todayQueries: number;
  dailyQueries: number;
}
interface Answer {
  answer: string;
  command: string;
  provider: string;
  model: string;
  usedAccount: boolean;
  marketSymbol?: string | null;
  allowance: Allowance;
}

export function AdvisorPanel({ commands, active, signedIn, allowance }: { commands: Command[]; active: boolean; signedIn: boolean; allowance: Allowance | null }) {
  const [line, setLine] = useState('');
  const [data, setData] = useState('');
  const [includeAccount, setIncludeAccount] = useState(true);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Answer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const used = res?.allowance ?? allowance;

  const ask = async () => {
    if (!line.trim() || busy || !active) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/advisor/finance', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ command: line.trim(), data: data.trim() || undefined, includeAccount }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error ?? `the advisor failed (${r.status})`);
      setRes(b as Answer);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setData((await f.text()).slice(0, 40_000));
  };

  return (
    <section className="mt-8 rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
      <div className="flex flex-wrap gap-2">
        {commands.map((c) => (
          <button
            key={c.name}
            type="button"
            title={c.description}
            onClick={() => setLine((cur) => `/${c.name} ${cur.replace(/^\s*\/[\w-]+\s*/, '')}`)}
            className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs text-orange-300 hover:border-orange-500"
          >
            /{c.name}
          </button>
        ))}
      </div>

      <label className="mt-4 block text-xs uppercase tracking-wider text-zinc-500" htmlFor="advisor-line">Command or question</label>
      <input
        id="advisor-line"
        value={line}
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') void ask(); }}
        maxLength={4000}
        placeholder="/runway cash 120000, burn 15000 a month   or   /analyze how is NVDA valued?"
        className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-orange-500 focus:outline-none"
      />

      <label className="mt-4 block text-xs uppercase tracking-wider text-zinc-500" htmlFor="advisor-data">Figures or CSV (optional)</label>
      <textarea
        id="advisor-data"
        value={data}
        onChange={(e) => setData(e.target.value)}
        rows={5}
        maxLength={40_000}
        placeholder={'month,revenue,spend\n2026-09,41000,52000\n2026-10,44500,53100'}
        className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-orange-500 focus:outline-none"
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-zinc-400">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={includeAccount} onChange={(e) => setIncludeAccount(e.target.checked)} className="accent-orange-500" />
          Include my b1dz account (P&amp;L, balances, recent trades)
        </label>
        <label className="cursor-pointer text-orange-400 hover:text-orange-300">
          load a CSV file
          <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => void ask()}
          disabled={busy || !active || !line.trim()}
          className="rounded-lg bg-gradient-to-r from-orange-500 to-amber-500 px-4 py-2 text-sm font-semibold text-black transition hover:from-orange-400 hover:to-amber-400 disabled:opacity-40"
        >
          {busy ? 'working… (up to 2 minutes)' : 'Ask the advisor'}
        </button>
        {!active && <span className="text-sm text-zinc-500">{signedIn ? 'Buy the plugin above to run commands.' : 'Sign in and buy the plugin to run commands.'}</span>}
        {active && used && <span className="text-xs text-zinc-500">{used.todayQueries}/{used.dailyQueries} answers today</span>}
      </div>

      {err && <p role="alert" className="mt-4 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300">{err}</p>}
      {res && (
        <div className="mt-5">
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200">{res.answer}</pre>
          <p className="mt-2 text-[11px] text-zinc-600">
            /{res.command} · {res.provider} · {res.model}{res.marketSymbol ? ` · with b1dz market data for ${res.marketSymbol}` : ''}{res.usedAccount ? ' · with your b1dz account snapshot' : ''}
          </p>
        </div>
      )}
    </section>
  );
}
