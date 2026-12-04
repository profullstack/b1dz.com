'use client';

/**
 * The manual order ticket: fill it, review it, place it.
 *
 * One implementation for every place an order can start: the watchlist
 * panel's dialog and the Order tab of the ticker hover card. An order is
 * always the user's explicit click. Paper and live accounts are labelled on
 * every step. The browser never holds a broker key; /api/terminal/orders
 * relays the ticket to the daemon, which needs the trading session unlocked.
 */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { describeOrder, estimateOrderUsd, parseManualOrder } from '@b1dz/core/terminal';
import { formatValue } from '@b1dz/research/format';

export interface BrokerInfo {
  id: string;
  label: string;
  paper: boolean;
  fractional: boolean;
}
export interface Position {
  symbol: string;
  qty: number;
  avgEntry: number;
  marketValue: number;
}
export interface Order {
  orderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  type: string;
  qty: number;
  filledQty: number;
  limitPrice?: number;
  fillPrice?: number;
  status: string;
  open: boolean;
}
export interface Account {
  brokers: BrokerInfo[];
  broker?: string;
  label?: string;
  paper?: boolean;
  fractional?: boolean;
  maxOrderUsd?: number | null;
  buyingPowerUsd?: number;
  positions?: Position[];
  orders?: Order[];
  session?: string | null;
  ordersSupported?: boolean;
  error?: string;
  locked?: boolean;
}
export interface OrderResult {
  ok: boolean;
  message: string;
  orderId?: string;
  status?: string;
  needsConfirm?: { id: string; url?: string };
}
interface Ticket {
  side: 'buy' | 'sell';
  sizeBy: 'shares' | 'usd';
  size: string;
  type: 'market' | 'limit';
  limit: string;
  tif: 'day' | 'gtc';
  ext: boolean;
  step: 'edit' | 'review' | 'sending' | 'done';
  liveAck: boolean;
  error?: string;
  result?: OrderResult;
}

/** Fired on window after an order is placed, confirmed or canceled, so every open account view reloads. */
export const ORDERS_CHANGED = 'b1dz:orders-changed';

export const usd = (v: number | null | undefined) => (v == null ? '' : formatValue(v, 'usd', 2));

export async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: T & { error?: string } }> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', ...init, headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: { error: (e as Error).message || 'network error' } as T & { error?: string } };
  }
}

/** The broker account as /api/terminal/broker answers it, with a locked session and failures folded in. */
export async function fetchAccount(broker?: string): Promise<Account> {
  const r = await api<Account>(`/api/terminal/broker${broker ? `?broker=${encodeURIComponent(broker)}` : ''}`);
  if (r.status === 423) return { brokers: [], locked: true, error: r.body.error };
  if (r.ok || Array.isArray(r.body.brokers)) return { ...r.body, brokers: r.body.brokers ?? [] };
  return { brokers: [], error: r.body.error ?? `HTTP ${r.status}` };
}

export async function cancelOrder(orderId: string, broker?: string): Promise<{ ok: boolean; message: string }> {
  const r = await api('/api/terminal/orders/cancel', { method: 'POST', body: JSON.stringify({ orderId, broker }) });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ORDERS_CHANGED));
  return { ok: r.ok, message: r.ok ? 'order canceled' : `cancel failed: ${r.body.error ?? `HTTP ${r.status}`}` };
}

export function OrderTicket(props: {
  symbol: string;
  side: 'buy' | 'sell';
  /** Shares to start with (a sell opened from a position starts with what is held). */
  qty?: number;
  /** null while the account is loading. */
  account: Account | null;
  /** Latest close, for the estimate and the limit placeholder. */
  last: number | null;
  /** Shown as the last close when there is none to show. */
  lastMissing?: string;
  /** Focus the size box when the ticket appears. */
  autoFocus?: boolean;
  onClose: () => void;
  onSending?: (sending: boolean) => void;
  flash?: (text: string) => void;
}) {
  const { account, last } = props;
  const symbol = props.symbol.trim().toUpperCase();
  const [ticket, setTicketState] = useState<Ticket>(() => ({
    side: props.side,
    sizeBy: 'shares',
    size: props.qty ? String(props.qty) : '',
    type: 'market',
    limit: '',
    tif: 'day',
    ext: false,
    step: 'edit',
    liveAck: false,
  }));
  const setTicket = (next: Ticket) => {
    if ((next.step === 'sending') !== (ticket.step === 'sending')) props.onSending?.(next.step === 'sending');
    setTicketState(next);
  };

  const live = account?.paper === false;
  const ready = !!account?.broker && !account.error;
  const held = useMemo(() => new Map((account?.positions ?? []).map((p) => [p.symbol.toUpperCase(), p.qty])), [account]);

  const ticketOrder = useMemo(
    () =>
      parseManualOrder({
        symbol,
        side: ticket.side,
        type: ticket.type,
        tif: ticket.tif,
        ...(ticket.sizeBy === 'usd' ? { notionalUsd: ticket.size } : { qty: ticket.size }),
        ...(ticket.type === 'limit' ? { limitPrice: ticket.limit } : {}),
        ...(ticket.ext ? { extendedHours: true } : {}),
      }),
    [symbol, ticket],
  );
  const est = ticketOrder.ok ? estimateOrderUsd(ticketOrder.order, last ?? 0) : 0;

  const review = () => {
    if (!ticketOrder.ok) return setTicket({ ...ticket, error: ticketOrder.error });
    const o = ticketOrder.order;
    if (account?.fractional === false && o.qty != null && !Number.isInteger(o.qty)) return setTicket({ ...ticket, error: `${account.label} takes whole shares only` });
    if (o.side === 'sell' && o.qty != null && o.qty > (held.get(o.symbol) ?? 0)) {
      return setTicket({ ...ticket, error: `You hold ${held.get(o.symbol) ?? 0} ${o.symbol}. Short selling is not available here.` });
    }
    setTicket({ ...ticket, step: 'review', error: undefined });
  };

  const finish = (t: Ticket, r: { ok: boolean; status: number; body: { result?: OrderResult; error?: string; locked?: boolean } }) => {
    const result = r.body.result;
    props.onSending?.(false);
    if (result?.needsConfirm) return setTicketState({ ...t, step: 'review', result, error: undefined });
    if (r.ok && result?.ok) {
      setTicketState({ ...t, step: 'done', result, error: undefined });
      props.flash?.(`${t.side} ${symbol}: ${result.status ?? 'sent'}`);
    } else setTicketState({ ...t, step: 'edit', result: undefined, error: r.body.error ?? result?.message ?? `HTTP ${r.status}` });
    window.dispatchEvent(new Event(ORDERS_CHANGED));
  };

  const place = async () => {
    if (!ticketOrder.ok) return;
    const t: Ticket = { ...ticket, step: 'sending', error: undefined };
    setTicket(t);
    finish(t, await api('/api/terminal/orders', { method: 'POST', body: JSON.stringify({ ...ticketOrder.order, broker: account?.broker }) }));
  };

  const confirm = async () => {
    const id = ticket.result?.needsConfirm?.id;
    if (!id) return;
    const t: Ticket = { ...ticket, step: 'sending', error: undefined };
    setTicket(t);
    finish({ ...t, result: undefined }, await api('/api/terminal/orders/confirm', { method: 'POST', body: JSON.stringify({ confirmId: id, broker: account?.broker }) }));
  };

  return (
    <div className="text-[13px]">
      <div className="mb-3 flex items-center gap-2">
        <span className="font-semibold text-amber-300">
          {ticket.side === 'buy' ? 'Buy' : 'Sell'} {symbol}
        </span>
        {account?.broker && <span className={`rounded px-1.5 text-[11px] font-semibold ${live ? 'bg-red-500 text-white' : 'bg-zinc-700 text-zinc-200'}`}>{live ? 'LIVE' : 'PAPER'}</span>}
        <span className="ml-auto text-xs text-zinc-500">{account?.label ?? ''}</span>
      </div>

      {!ready && (
        <p className="mb-3 text-amber-200">
          {account?.locked ? (
            <>
              Trading is locked.{' '}
              <Link href="/settings" className="underline">
                Unlock it in Settings
              </Link>
              .
            </>
          ) : account?.error ? (
            account.error
          ) : account && !account.brokers.length ? (
            <>
              No broker linked.{' '}
              <Link href="/settings?tab=plugins" className="underline">
                Add Alpaca or moomoo in Settings
              </Link>
              .
            </>
          ) : (
            'Loading your account…'
          )}
        </p>
      )}

      {ticket.step === 'edit' && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            review();
          }}
        >
          <div className="flex gap-1">
            {(['buy', 'sell'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={ticket.side === s}
                onClick={() => setTicket({ ...ticket, side: s, error: undefined })}
                className={`flex-1 rounded px-2 py-1 ${ticket.side === s ? (s === 'buy' ? 'bg-emerald-500 text-zinc-950' : 'bg-red-500 text-white') : 'border border-zinc-700 text-zinc-400'}`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <label className="flex-1 text-xs text-zinc-500">
              {ticket.sizeBy === 'usd' ? 'Dollars' : 'Shares'}
              <input
                autoFocus={props.autoFocus}
                inputMode="decimal"
                value={ticket.size}
                onChange={(e) => setTicket({ ...ticket, size: e.target.value, error: undefined })}
                className="mt-0.5 block w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100 focus:border-amber-400 focus:outline-none"
              />
            </label>
            {account?.fractional && ticket.type === 'market' && (
              <button
                type="button"
                onClick={() => setTicket({ ...ticket, sizeBy: ticket.sizeBy === 'usd' ? 'shares' : 'usd', size: '', error: undefined })}
                className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-100"
              >
                by {ticket.sizeBy === 'usd' ? 'shares' : 'dollars'}
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <label className="flex-1 text-xs text-zinc-500">
              Type
              <select
                value={ticket.type}
                onChange={(e) => {
                  const type = e.target.value as 'market' | 'limit';
                  setTicket({ ...ticket, type, sizeBy: type === 'limit' ? 'shares' : ticket.sizeBy, ext: type === 'limit' ? ticket.ext : false, error: undefined });
                }}
                className="mt-0.5 block w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
              >
                <option value="market">market</option>
                <option value="limit">limit</option>
              </select>
            </label>
            {ticket.type === 'limit' && (
              <label className="flex-1 text-xs text-zinc-500">
                Limit price
                <input
                  inputMode="decimal"
                  value={ticket.limit}
                  placeholder={last != null ? String(last) : ''}
                  onChange={(e) => setTicket({ ...ticket, limit: e.target.value, error: undefined })}
                  className="mt-0.5 block w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100 focus:border-amber-400 focus:outline-none"
                />
              </label>
            )}
            <label className="text-xs text-zinc-500">
              Good for
              <select value={ticket.tif} onChange={(e) => setTicket({ ...ticket, tif: e.target.value as 'day' | 'gtc' })} className="mt-0.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100">
                <option value="day">day</option>
                <option value="gtc">until canceled</option>
              </select>
            </label>
          </div>
          {ticket.type === 'limit' && (
            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <input type="checkbox" checked={ticket.ext} onChange={(e) => setTicket({ ...ticket, ext: e.target.checked })} />
              Allow pre-market and after-hours fills
            </label>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-zinc-500">Last close</dt>
            <dd className="text-right tabular-nums text-zinc-300">{last != null ? formatValue(last, 'num', 2) : (props.lastMissing ?? '')}</dd>
            <dt className="text-zinc-500">You hold</dt>
            <dd className="text-right tabular-nums text-zinc-300">{held.get(symbol) ?? 0}</dd>
            <dt className="text-zinc-500">Buying power</dt>
            <dd className="text-right tabular-nums text-zinc-300">{usd(account?.buyingPowerUsd)}</dd>
            {est > 0 && (
              <>
                <dt className="text-zinc-500">About</dt>
                <dd className="text-right tabular-nums text-zinc-300">{usd(est)}</dd>
              </>
            )}
          </dl>
          {ticket.error && <p className="text-xs text-red-400">{ticket.error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={props.onClose} className="rounded border border-zinc-700 px-3 py-1 text-zinc-400 hover:text-zinc-100">
              cancel
            </button>
            <button type="submit" disabled={!ready} className="rounded bg-amber-400 px-3 py-1 font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40">
              review
            </button>
          </div>
        </form>
      )}

      {(ticket.step === 'review' || ticket.step === 'sending') && ticketOrder.ok && (
        <div className="space-y-2">
          <p className="text-zinc-100">{describeOrder(ticketOrder.order)}</p>
          <p className="text-xs text-zinc-500">
            {account?.label} · {live ? 'real money' : 'paper account, no real money'}
            {est > 0 ? ` · about ${usd(est)}` : ''}
            {ticketOrder.order.type === 'market' ? ' · a market order fills at the next available price' : ''}
          </p>
          {ticket.result?.needsConfirm && (
            <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-200">
              <div className="font-semibold">{account?.label} asks you to confirm:</div>
              <div>{ticket.result.message}</div>
              {ticket.result.needsConfirm.url && (
                <a href={ticket.result.needsConfirm.url} target="_blank" rel="noopener noreferrer" className="underline">
                  Open at {account?.label} ↗
                </a>
              )}
            </div>
          )}
          {live && !ticket.result?.needsConfirm && (
            <label className="flex items-start gap-2 text-xs text-red-300">
              <input type="checkbox" className="mt-0.5" checked={ticket.liveAck} onChange={(e) => setTicket({ ...ticket, liveAck: e.target.checked })} />
              This is a real order with real money on my {account?.label} account.
            </label>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" disabled={ticket.step === 'sending'} onClick={() => setTicket({ ...ticket, step: 'edit', result: undefined })} className="rounded border border-zinc-700 px-3 py-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-40">
              back
            </button>
            {ticket.result?.needsConfirm ? (
              <button type="button" disabled={ticket.step === 'sending'} onClick={() => void confirm()} className="rounded bg-amber-400 px-3 py-1 font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-40">
                {ticket.step === 'sending' ? 'sending…' : 'confirm and send'}
              </button>
            ) : (
              <button
                type="button"
                disabled={ticket.step === 'sending' || (live && !ticket.liveAck)}
                onClick={() => void place()}
                className={`rounded px-3 py-1 font-semibold disabled:opacity-40 ${ticket.side === 'buy' ? 'bg-emerald-500 text-zinc-950 hover:bg-emerald-400' : 'bg-red-500 text-white hover:bg-red-400'}`}
              >
                {ticket.step === 'sending' ? 'sending…' : `place ${live ? 'live' : 'paper'} order`}
              </button>
            )}
          </div>
        </div>
      )}

      {ticket.step === 'done' && (
        <div className="space-y-2">
          <p className="text-emerald-300">Order sent: {ticket.result?.status ?? 'accepted'}</p>
          <p className="text-xs text-zinc-500">{ticket.result?.message}</p>
          <div className="flex justify-end">
            <button type="button" autoFocus={props.autoFocus} onClick={props.onClose} className="rounded bg-amber-400 px-3 py-1 font-semibold text-zinc-950 hover:bg-amber-300">
              done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
