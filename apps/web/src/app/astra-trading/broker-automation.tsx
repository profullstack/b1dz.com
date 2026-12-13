'use client';

import Link from 'next/link';
import { ASTRA_KRAKEN_ORDER_CAP_USD } from '@b1dz/core/astra-live';
import { useEffect, useState, type FormEvent } from 'react';

const endpoint = '/api/astra-trading/broker';
const control = 'rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm disabled:opacity-50';
const label = 'grid gap-1 text-sm text-zinc-300';

const fields = [
  ['order_usd', 'Max order value, USD'],
  ['exposure_usd', 'Max exposure for new buys, USD'],
  ['daily_usd', 'Max daily order value, USD'],
  ['price_bps', 'Max price deviation, basis points'],
] as const;
type LimitName = typeof fields[number][0];
type Profile = Record<LimitName, number> & { broker: 'kraken' | 'alpaca'; mode: 'paper' | 'live'; enabled: boolean };
type Order = {
  broker: string;
  mode: string;
  symbol: string;
  side: string;
  status: string;
  executed_usd: number | null;
  profit_usd: number | null;
  fee_preview_usd: number | null;
  created_at: string;
};
type BrokerState = { profile: Profile | null; orders: Order[]; krakenLive: boolean };

export function BrokerAutomation({ access }: { access: boolean }) {
  const [state, setState] = useState<BrokerState | null>(null);
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch(endpoint, { cache: 'no-store' });
    if (!response.ok) throw new Error('Broker automation settings are temporarily unavailable.');
    const settings = await response.json() as BrokerState;
    setState(settings);
    return settings;
  }

  useEffect(() => {
    void load().then(({ profile }) => { if (profile) setMode(profile.mode); })
      .catch((error: Error) => { setFailed(true); setMessage(error.message); });
  }, []);

  async function update(data: Record<string, unknown>, confirmation: string) {
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      if (!result.ok) throw new Error((await result.json().catch(() => null))?.error ?? 'Please try again.');
      await load();
      setConfirmed(false);
      setMessage(confirmation);
    } catch (error) {
      setFailed(true);
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'enable' ? 'enable' : 'save';
    void update({
      action, confirmed,
      limits: {
        broker: mode === 'paper' ? 'alpaca' : 'kraken', mode,
        orderUsd: Number(values.get('order_usd')), exposureUsd: Number(values.get('exposure_usd')),
        dailyUsd: Number(values.get('daily_usd')), priceBps: Number(values.get('price_bps')),
      },
    }, action === 'enable' ? 'Broker automation enabled.' : 'Limits saved. Broker automation is paused.');
  }

  return (
    <details id="broker-automation" className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <summary className="cursor-pointer font-semibold">Broker automation {state?.profile?.enabled && <span className="ml-2 text-sm font-normal text-emerald-300">Enabled</span>}</summary>
      <p className="mt-3 text-sm text-zinc-400">
        The 50-day BTC and ETH strategy checks for orders in the first 30 minutes after the UTC close. Connect your own broker and keep your trading session unlocked in <Link href="/settings" className="text-orange-400 hover:underline">Settings</Link>.
      </p>
      <p className="mt-2 text-sm text-zinc-400">
        Live fee preview is 1.5% of positive realized profit after broker fees and average entry cost. Fee collection is inactive.
      </p>
      {state?.profile?.enabled && <button className={`${control} mt-3 hover:border-orange-400`} type="button" disabled={busy}
        onClick={() => { void update({ action: 'pause' }, 'Automation paused. Current broker holdings remain in your account.'); }}>Pause broker automation</button>}
      {state && access && (
        <form key={JSON.stringify(state.profile)} onSubmit={submit} className="mt-4 space-y-3">
          <label className={label}>Broker account
            <select value={mode} className={control} onChange={(event) => { setMode(event.target.value as 'paper' | 'live'); setConfirmed(false); }}>
              <option value="paper">Alpaca paper account</option>
              <option value="live">Kraken live account</option>
            </select>
          </label>
          {mode === 'live' && !state.krakenLive && <p className="text-sm text-amber-300">Kraken live execution is unavailable. You can save your limits now.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {fields.map(([name, text]) => (
              <label key={name} className={label}>{text}
                <input className={control} name={name} type="number" required step={1}
                  min={name === 'price_bps' ? 1 : 10} max={name === 'price_bps' || (name === 'order_usd' && mode === 'live') ? ASTRA_KRAKEN_ORDER_CAP_USD : 100000}
                  defaultValue={state.profile?.[name]} />
              </label>
            ))}
          </div>
          <label className="flex items-start gap-2 text-sm text-zinc-300">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            Allow Astra to place automatic {mode === 'live' ? 'real-money Kraken' : 'Alpaca paper'} orders within these limits.
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={control} type="submit" value="save" disabled={busy}>Save limits with automation paused</button>
            <button className={`${control} border-orange-500/60`} type="submit" value="enable"
              disabled={busy || !confirmed || (mode === 'live' && !state.krakenLive)}>Enable automatic orders</button>
          </div>
        </form>
      )}
      {state?.orders.length ? (
        <ul className="mt-3 space-y-1 text-sm text-zinc-300" aria-label="Recent broker orders">
          {state.orders.map((order) => <li key={`${order.created_at}:${order.symbol}`}>
            {order.symbol} {order.side} on {order.broker} ({order.mode}) · {order.status}
            {order.executed_usd !== null && ` · $${Number(order.executed_usd).toFixed(2)} filled`}
            {order.profit_usd !== null && ` · $${Number(order.profit_usd).toFixed(2)} realized P&L`}
            {order.fee_preview_usd !== null && ` · $${Number(order.fee_preview_usd).toFixed(2)} fee preview`}
          </li>)}
        </ul>
      ) : null}
      {message && <p role={failed ? 'alert' : 'status'} className={`mt-3 text-sm ${failed ? 'text-red-300' : 'text-emerald-300'}`}>{message}</p>}
    </details>
  );
}
