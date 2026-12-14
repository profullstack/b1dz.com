'use client';

import Link from 'next/link';
import { ASTRA_KRAKEN_DEFAULT_LIMITS, ASTRA_KRAKEN_ORDER_CAP_USD, type AstraKrakenStatus, type AstraMode } from '@b1dz/core/astra-live';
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
type BrokerState = { profile: Profile | null; orders: Order[]; krakenStatus: AstraKrakenStatus; rememberKraken: boolean };

const krakenDefaults: Record<LimitName, number> = {
  order_usd: ASTRA_KRAKEN_DEFAULT_LIMITS.orderUsd,
  exposure_usd: ASTRA_KRAKEN_DEFAULT_LIMITS.exposureUsd,
  daily_usd: ASTRA_KRAKEN_DEFAULT_LIMITS.dailyUsd,
  price_bps: ASTRA_KRAKEN_DEFAULT_LIMITS.priceBps,
};
const krakenMessages: Record<AstraKrakenStatus, string> = {
  'missing-keys': 'Save your Kraken API key and secret under Settings → Plugins → Kraken, then unlock trading.',
  locked: 'Unlock your trading session in Settings to use your Kraken key.',
  configured: 'Your Kraken key is saved. Astra will check its permissions before enabling orders.',
  managed: 'Astra can use your saved Kraken connection across restarts.',
  ready: 'Kraken is connected and the key has the required trading permissions.',
  permissions: 'In Kraken, allow Query Funds, Query Open Orders & Trades, Query Closed Orders & Trades, and Create & Modify Orders.',
  'broker-error': 'Kraken could not verify your key. Check its secret, expiry and IP restrictions, then try again.',
  offline: 'The trading service is temporarily unreachable. Try the connection check again.',
};


export function BrokerAutomation({ access }: { access: boolean }) {
  const [state, setState] = useState<BrokerState | null>(null);
  const [mode, setMode] = useState<AstraMode>('paper');
  const [drafts, setDrafts] = useState<Partial<Record<AstraMode, Partial<Record<LimitName, string>>>>>({});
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
      const body = await result.json().catch(() => null) as { error?: string; krakenStatus?: AstraKrakenStatus } | null;
      if (body?.krakenStatus) {
        const { krakenStatus } = body;
        setState((previous) => previous && { ...previous, krakenStatus });
      }
      if (!result.ok) throw new Error(body?.error ?? 'Please try again.');
      if (!body?.krakenStatus) await load();
      if (data.action !== 'check-kraken') setConfirmed(false);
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

  const krakenStatus = state?.krakenStatus;
  const canEnableKraken = krakenStatus === 'ready' || krakenStatus === 'configured' || krakenStatus === 'managed';

  return (
    <details id="broker-automation" className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <summary className="cursor-pointer font-semibold">Broker automation {state?.profile?.enabled && <span className="ml-2 text-sm font-normal text-emerald-300">Enabled</span>}</summary>
      <p className="mt-3 text-sm text-zinc-400">
        The 50-day BTC and ETH strategy checks for orders in the first 30 minutes after the UTC close. You can manage your broker keys in <Link href="/settings" className="text-orange-400 hover:underline">Settings</Link>.
      </p>
      <p className="mt-2 text-sm text-zinc-400">
        Live fee preview is 1.5% of positive realized profit after broker fees and average entry cost. Fee collection is inactive.
      </p>
      {state?.profile?.enabled && <button className={`${control} mt-3 hover:border-orange-400`} type="button" disabled={busy}
        onClick={() => { void update({ action: 'pause' }, 'Automation paused. Current broker holdings remain in your account.'); }}>Pause broker automation</button>}
      {state && access && (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label className={label}>Broker account
            <select value={mode} className={control} onChange={(event) => { setMode(event.target.value as AstraMode); setConfirmed(false); }}>
              <option value="paper">Alpaca paper account</option>
              <option value="live">Kraken live account</option>
            </select>
          </label>
          {mode === 'live' && krakenStatus && (
            <div className="space-y-2">
              <p role="status" className={`text-sm ${canEnableKraken ? 'text-zinc-300' : 'text-amber-300'}`}>{krakenMessages[krakenStatus]}</p>
              {krakenStatus === 'missing-keys' && (
                <Link href="/store#kraken" className="mr-3 text-sm text-orange-400 hover:underline">Get the free Kraken connector</Link>
              )}
              {state.rememberKraken && krakenStatus === 'locked' && (
                <p className="text-sm text-zinc-300">Unlock trading once in Settings so Astra can verify and remember your Kraken connection.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <button className={control} type="button" disabled={busy}
                  onClick={() => { void update({ action: 'check-kraken' }, ''); }}>Check Kraken connection</button>
                {state.rememberKraken ? (
                  <button className={control} type="button" disabled={busy}
                    onClick={() => { void update({ action: 'forget-kraken' }, 'Astra will use your vault when trading is unlocked.'); }}>Require vault unlock again</button>
                ) : (
                  <button className={control} type="button" disabled={busy || krakenStatus === 'missing-keys'}
                    onClick={() => { void update({ action: 'remember-kraken' }, ''); }}>Keep Kraken connected for Astra</button>
                )}
              </div>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {fields.map(([name, text]) => (
              <label key={name} className={label}>{text}
                <input className={control} name={name} type="number" required step={1}
                  min={name === 'price_bps' ? 1 : 10} max={name === 'price_bps' || (name === 'order_usd' && mode === 'live') ? ASTRA_KRAKEN_ORDER_CAP_USD : 100000}
                  value={drafts[mode]?.[name] ?? (state.profile?.mode === mode ? state.profile[name] : mode === 'live' ? krakenDefaults[name] : '')}
                  onChange={(event) => {
                    const value = event.target.value;
                    setConfirmed(false);
                    setDrafts((previous) => ({ ...previous, [mode]: { ...previous[mode], [name]: value } }));
                  }} />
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
              disabled={busy || !confirmed || (mode === 'live' && !canEnableKraken)}>Enable automatic orders</button>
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
