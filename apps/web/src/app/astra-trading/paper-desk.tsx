'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ASTRA_PAPER_PRESETS, PAPER_BANKROLL, PAPER_FEE, PAPER_SYMBOLS, paperEquity,
  type PaperPortfolio, type PaperPresetId,
} from '@b1dz/core/astra-paper';

type Portfolio = { id: PaperPresetId; state: PaperPortfolio | null };
type Snapshot = { portfolios: Portfolio[]; delayed: boolean };

const endpoint = '/api/astra-trading/paper';
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dayLabel = (ts: number) => new Date(ts).toISOString().slice(0, 10);
const timeLabel = (ts: number) => `${new Date(ts).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const linkClass = 'text-orange-400 hover:text-orange-300 hover:underline';

async function send(body: object) {
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not update your paper strategies.');
  return data;
}

export function AstraPaperDesk() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<PaperPresetId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sync = useCallback(async () => {
    try {
      const response = await fetch(endpoint, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load your paper agents.');
      setSnapshot(data as Snapshot);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { void sync(); }, [sync]);
  useEffect(() => {
    if (busy) return;
    const timer = window.setInterval(() => { void sync(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [busy, sync]);

  async function toggle(strategy: PaperPresetId, active: boolean) {
    setBusy(strategy);
    setError(null);
    try {
      await send({ strategy, action: active ? 'pause' : 'enable' });
      await sync();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mt-7 space-y-4" aria-labelledby="paper-strategies">
      <h2 id="paper-strategies" className="text-2xl font-semibold">Paper trading agents</h2>
      <p className="max-w-3xl text-sm text-zinc-300">
        Each agent starts with {dollars.format(PAPER_BANKROLL)} in virtual cash and checks BTC and ETH daily Kraken prices in the background.
        Signals fill at the next UTC close with a {(100 * PAPER_FEE).toFixed(2)}% fee on the simulated trade.
      </p>
      {error && <p role="alert" className="text-sm text-red-300">{error} <button onClick={() => { void sync(); }} className={linkClass}>Refresh</button></p>}
      {snapshot?.delayed && <p role="status" className="text-sm text-amber-300">Some portfolios are waiting for complete market data.</p>}
      {!snapshot && !error && <p role="status" className="text-sm text-zinc-400">Loading paper strategies…</p>}

      <div className="grid gap-4 md:grid-cols-3">
        {ASTRA_PAPER_PRESETS.map((preset) => {
          const state = snapshot?.portfolios.find(({ id }) => id === preset.id)?.state;
          const active = state?.enabled ?? false;
          const agent = active ? state?.agent : undefined;
          const targets = agent?.targets;
          const agentStale = !!agent && Date.now() - agent.checkedAt > 10 * 60_000;
          return (
            <article key={preset.id} className="squircle flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900 p-4">
              <h3 className="text-lg font-semibold">{preset.name}</h3>
              <p className="text-sm text-zinc-300">{preset.summary} <Link href={`/astra-trading?lesson=${encodeURIComponent(preset.lesson)}`} className={linkClass}>Strategy guide</Link></p>
              {state && (
                <dl className="space-y-1 text-sm text-zinc-300">
                  <div className="flex justify-between gap-2"><dt>Paper equity</dt><dd>{dollars.format(paperEquity(state))}</dd></div>
                  <div className="flex justify-between gap-2"><dt>Cash</dt><dd>{dollars.format(state.cash)}</dd></div>
                  <div className="flex justify-between gap-2"><dt>Simulated fills</dt><dd>{state.fillCount}</dd></div>
                  {PAPER_SYMBOLS.filter((symbol) => state.units[symbol] > 0).map((symbol) => (
                    <div key={symbol} className="flex justify-between gap-2"><dt>{symbol.split('-')[0]}</dt><dd>{dollars.format(state.units[symbol] * state.prices[symbol])}</dd></div>
                  ))}
                  <div className="text-xs text-zinc-400"><dt className="sr-only">Last update</dt><dd>{state.pricedDay ? `Last processed candle ${dayLabel(state.pricedDay)} UTC` : `Enabled ${dayLabel(state.startedAt)} UTC`}</dd></div>
                </dl>
              )}
              {agent && (
                <dl className="space-y-1 border-t border-zinc-800 pt-2 text-xs text-zinc-300">
                  <div className="flex justify-between gap-2"><dt>Last agent check</dt><dd>{timeLabel(agent.checkedAt)}</dd></div>
                  {agent.status === 'watching' && !agentStale && (
                    <>
                      <div className="flex justify-between gap-2"><dt>Next close</dt><dd>{timeLabel(agent.nextCloseAt)}</dd></div>
                      <div>
                        <dt className="font-medium">Next planned allocation</dt>
                        <dd>{targets ? `BTC ${targets['BTC-USD'] * 100}% · ETH ${targets['ETH-USD'] * 100}% · Cash ${(1 - targets['BTC-USD'] - targets['ETH-USD']) * 100}%` : 'Hold current allocations'}</dd>
                      </div>
                    </>
                  )}
                </dl>
              )}
              {!!state?.fills.length && (
                <details className="accordion text-sm text-zinc-300">
                  <summary className="cursor-pointer">Recent simulated fills</summary>
                  <ul className="mt-2 space-y-2 text-xs">
                    {state.fills.slice(-5).reverse().map((fill) => (
                      <li key={`${fill.day}-${fill.symbol}-${fill.side}`}>
                        {dayLabel(fill.day)} · {fill.side === 'buy' ? 'Buy' : 'Sell'} {fill.symbol.split('-')[0]} · {dollars.format(fill.notional)} at {dollars.format(fill.price)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                <span className={`text-sm ${active && agent && !agentStale ? 'text-emerald-300' : 'text-zinc-400'}`}>
                  {active ? agentStale ? 'Check overdue' : agent ? 'Paper active' : 'Starting agent…' : state ? 'Paused' : 'Available'}
                </span>
                <button
                  type="button"
                  disabled={!!busy || !snapshot}
                  onClick={() => { void toggle(preset.id, active); }}
                  className="rounded-lg border border-orange-500/40 px-3 py-1.5 text-sm text-orange-200 hover:bg-orange-500/10 disabled:opacity-50"
                >
                  {busy === preset.id ? 'Saving…' : active ? 'Pause paper trading' : state ? 'Resume paper trading' : 'Enable paper trading'}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
