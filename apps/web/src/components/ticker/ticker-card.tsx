'use client';

/**
 * The card a <Ticker> opens: one-year chart, headlines, and an Order tab with
 * the same ticket the watchlist panel uses. Data comes from the research
 * cards the terminal already shows (price history and news), fetched once per
 * symbol and kept for five minutes.
 */
import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { formatValue, isoDate } from '@b1dz/research/format';
import type { ChartBlock } from '@b1dz/research/types';
import { cardUrl, lineGeometry, nearestIndex } from '@/app/terminal/logic';
import { ago, canOrder, chartFrom, newsFrom, placeCard, terminalHref, tickerCards, type CardCall, type TickerRef, type YearChart } from './logic';
import { ORDERS_CHANGED, OrderTicket, cancelOrder, fetchAccount, usd, type Account } from './order-ticket';

export type CardTab = 'chart' | 'news' | 'order';

const WIDTH = 360;
const TTL_MS = 5 * 60_000;
/** A failed load is kept this long, so moving the pointer across a row of tickers does not re-ask a provider that just refused. */
const FAIL_TTL_MS = 45_000;

interface CardBody {
  blocks?: { kind: string }[];
  source?: string;
  asOf?: string;
  error?: string;
}
type Load = { status: 'loading' } | { status: 'ok'; body: CardBody } | { status: 'error'; message: string; auth: boolean };

const cache = new Map<string, { at: number; ttl: number; load: Promise<Load> }>();

function loadCard(call: CardCall): Promise<Load> {
  const url = cardUrl(call.id, call.params);
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.load;
  const load = fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
    .then(async (res): Promise<Load> => {
      const body = (await res.json().catch(() => ({}))) as CardBody;
      if (res.ok) return { status: 'ok', body };
      return { status: 'error', message: body.error ?? `HTTP ${res.status}`, auth: res.status === 401 };
    })
    .catch((e): Load => ({ status: 'error', message: (e as Error).message || 'network error', auth: false }));
  const entry = { at: Date.now(), ttl: TTL_MS, load };
  cache.set(url, entry);
  // A failure is remembered only briefly: long enough that hovering does not hammer, short enough to recover.
  void load.then((r) => {
    if (r.status !== 'ok') entry.ttl = FAIL_TTL_MS;
  });
  return load;
}

function useCard(call: CardCall | null): Load {
  const [state, setState] = useState<Load>({ status: 'loading' });
  const key = call ? cardUrl(call.id, call.params) : '';
  useEffect(() => {
    if (!call) return;
    let dead = false;
    setState({ status: 'loading' });
    void loadCard(call).then((r) => {
      if (!dead) setState(r);
    });
    return () => {
      dead = true;
    };
    // `key` stands for `call`: same card and params, same request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

const tone = (v: number | null | undefined) => (!v ? 'text-zinc-400' : v > 0 ? 'text-emerald-400' : 'text-red-400');

function YearChartView({ symbol, chart }: { symbol: string; chart: YearChart }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = WIDTH - 24;
  const height = 132;
  const block = useMemo<ChartBlock>(() => ({ kind: 'chart', xType: 'time', yFormat: 'num', series: [{ name: symbol, points: chart.points }] }), [symbol, chart]);
  const g = useMemo(() => lineGeometry(block, width, height), [block, width]);
  if (!g) return <p className="py-6 text-center text-xs text-zinc-500">(no data)</p>;
  const up = (chart.change ?? 0) >= 0;
  const stroke = up ? '#34d399' : '#f87171';
  const line = g.lines[0];
  const at = hover !== null ? g.xs[hover] : null;
  const price = at ? chart.points.find((p) => p[0] === at.value)?.[1] ?? null : null;
  const area = `${line.path}L${g.xs[g.xs.length - 1].x} ${g.plot.bottom}L${g.xs[0].x} ${g.plot.bottom}Z`;
  const fill = `ticker-fill-${up ? 'up' : 'down'}`;
  return (
    <div>
      <svg
        width={g.width}
        height={g.height}
        role="img"
        aria-label={`${symbol} daily close, one year`}
        className="block touch-none select-none"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setHover(nearestIndex(g.xs, e.clientX - box.left));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.28} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        {g.yTicks
          .filter((_, i) => i % 2 === 0)
          .map((t, i) => (
            <g key={i}>
              <line x1={g.plot.left} x2={g.plot.right} y1={t.y} y2={t.y} stroke="#27272a" strokeWidth={1} />
              <text x={g.plot.left - 6} y={t.y + 3} textAnchor="end" fontSize={10} fill="#71717a">
                {t.label}
              </text>
            </g>
          ))}
        <path d={area} fill={`url(#${fill})`} stroke="none" />
        <path d={line.path} fill="none" stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" />
        {at && <line x1={at.x} x2={at.x} y1={g.plot.top} y2={g.plot.bottom} stroke="#a1a1aa" strokeWidth={1} />}
        {g.xTicks.map((t, i) => (
          <text key={i} x={t.x} y={g.height - 4} textAnchor={t.anchor} fontSize={10} fill="#71717a">
            {t.label}
          </text>
        ))}
      </svg>
      <div className="flex justify-between pt-1 text-[11px] tabular-nums text-zinc-500">
        {at ? (
          <span className="text-zinc-300">
            {at.label} · {price === null ? '' : formatValue(price, 'num')}
          </span>
        ) : (
          <span>1Y daily close</span>
        )}
        <span>
          low {formatValue(chart.low, 'num')} · high {formatValue(chart.high, 'num')}
        </span>
      </div>
    </div>
  );
}

function OrderTab(props: { ticker: TickerRef; side: 'buy' | 'sell'; sideKey: number; last: number | null; signedIn: boolean; loginHref: string; flash?: (text: string) => void; done: () => void }) {
  const { ticker, signedIn } = props;
  const [account, setAccount] = useState<Account | null>(null);
  const orderable = canOrder(ticker);

  const reload = useCallback(() => {
    void fetchAccount().then(setAccount);
  }, []);
  useEffect(() => {
    if (!signedIn || !orderable) return;
    reload();
    window.addEventListener(ORDERS_CHANGED, reload);
    return () => window.removeEventListener(ORDERS_CHANGED, reload);
  }, [signedIn, orderable, reload]);

  if (!orderable) {
    return (
      <p className="text-xs leading-relaxed text-zinc-400">
        Manual orders here cover US stocks and ETFs through your linked broker.{' '}
        {ticker.kind === 'crypto' ? (
          <>
            Crypto is traded by your strategies:{' '}
            <Link href="/console" className="text-amber-300 underline">
              open the console
            </Link>
            .
          </>
        ) : (
          `${ticker.symbol} is not something a broker here can trade.`
        )}
      </p>
    );
  }
  if (!signedIn) {
    return (
      <p className="text-xs text-zinc-400">
        <Link href={props.loginHref} className="text-amber-300 underline">
          Sign in
        </Link>{' '}
        to buy and sell {ticker.symbol} through your own broker account.
      </p>
    );
  }

  const position = account?.positions?.find((p) => p.symbol.toUpperCase() === ticker.symbol);
  const orders = (account?.orders ?? []).filter((o) => o.symbol.toUpperCase() === ticker.symbol);
  const listed = [...orders.filter((o) => o.open), ...orders.filter((o) => !o.open).slice(0, 4)];

  return (
    <div className="space-y-3">
      <OrderTicket
        key={props.sideKey}
        symbol={ticker.symbol}
        side={props.side}
        qty={props.side === 'sell' ? position?.qty : undefined}
        account={account}
        last={props.last}
        autoFocus
        onClose={props.done}
        flash={props.flash}
      />
      {account?.broker && !account.error && (
        <div className="border-t border-zinc-800 pt-2 text-xs">
          <div className="mb-0.5 flex justify-between font-semibold text-zinc-300">
            <span>Your {ticker.symbol}</span>
            <span className="font-normal tabular-nums text-zinc-400">{position ? `${formatValue(position.qty, 'num', Number.isInteger(position.qty) ? 0 : 4)} held${position.marketValue ? ` · ${usd(position.marketValue)}` : ''}` : 'none held'}</span>
          </div>
          {account.ordersSupported && !listed.length && <p className="text-zinc-600">no orders</p>}
          <ul className="space-y-0.5">
            {listed.map((o) => (
              <li key={o.orderId} className="flex items-baseline gap-1">
                <span className={o.side === 'buy' ? 'text-emerald-400' : 'text-red-400'}>{o.side}</span>
                <span className="tabular-nums text-zinc-200">{o.qty || ''}</span>
                <span className="truncate text-zinc-500">
                  {o.type === 'limit' && o.limitPrice ? `limit ${formatValue(o.limitPrice, 'num', 2)}` : o.type}
                  {o.fillPrice ? ` · filled ${formatValue(o.fillPrice, 'num', 2)}` : ''}
                </span>
                <span className={`ml-auto ${o.open ? 'text-amber-300' : 'text-zinc-500'}`}>{o.status}</span>
                {o.open && (
                  <button
                    type="button"
                    onClick={() => void cancelOrder(o.orderId, account.broker).then((r) => props.flash?.(r.message))}
                    className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  >
                    cancel
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function TickerCard(props: {
  ref?: Ref<HTMLDivElement>;
  ticker: TickerRef;
  anchor: { left: number; top: number; width: number; height: number };
  shown: boolean;
  fadeMs: number;
  signedIn: boolean;
  loginHref: string;
  onOpen?: (ticker: TickerRef) => void;
  flash?: (text: string) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  /** The user started working in the card: keep it open. */
  onInteract: () => void;
  close: () => void;
}) {
  const { ticker, signedIn } = props;
  const [tab, setTab] = useState<CardTab>('chart');
  const [side, setSide] = useState<{ side: 'buy' | 'sell'; key: number }>({ side: 'buy', key: 0 });
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const el = useRef<HTMLDivElement | null>(null);
  const calls = useMemo(() => tickerCards(ticker), [ticker]);
  const price = useCard(signedIn ? calls.chart : null);
  // Headlines load when the card opens, so the News tab is ready by the time it is clicked.
  const news = useCard(signedIn ? calls.news : null);
  const chart = useMemo(() => (price.status === 'ok' ? chartFrom(price.body.blocks as never) : null), [price]);
  const headlines = useMemo(() => (news.status === 'ok' ? newsFrom(news.body.blocks as never) : []), [news]);
  const orderable = canOrder(ticker);

  const place = useCallback(() => {
    const node = el.current;
    if (!node) return;
    const width = Math.min(WIDTH, window.innerWidth - 16);
    const p = placeCard(props.anchor, { width, height: node.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    setPos((cur) => (cur && cur.left === p.left && cur.top === p.top ? cur : { left: p.left, top: p.top }));
  }, [props.anchor]);
  useLayoutEffect(() => {
    place();
    const node = el.current;
    if (!node) return;
    const ro = new ResizeObserver(place);
    ro.observe(node);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [place]);

  const trade = (s: 'buy' | 'sell') => {
    props.onInteract();
    setSide((cur) => ({ side: s, key: cur.key + 1 }));
    setTab('order');
  };
  const setRef = (node: HTMLDivElement | null) => {
    el.current = node;
    const r = props.ref;
    if (typeof r === 'function') r(node);
    else if (r) (r as { current: HTMLDivElement | null }).current = node;
  };

  const tabBtn = (id: CardTab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={`rounded px-2 py-0.5 ${tab === id ? 'bg-zinc-800 text-amber-300' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'}`}
    >
      {label}
    </button>
  );
  const now = Date.now();

  return (
    <div
      ref={setRef}
      role="dialog"
      aria-label={`${ticker.symbol}: chart, news and orders`}
      tabIndex={-1}
      data-ticker-card={ticker.symbol}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      onFocusCapture={(e) => {
        if (e.target !== e.currentTarget) props.onInteract();
      }}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, width: `min(${WIDTH}px, calc(100vw - 16px))`, transitionDuration: `${props.fadeMs}ms`, visibility: pos ? 'visible' : 'hidden' }}
      className={`fixed z-[60] rounded border border-zinc-700 bg-zinc-950 font-mono text-[13px] text-zinc-100 shadow-2xl shadow-black/60 outline-none transition-[opacity,transform] ease-out motion-reduce:transition-none ${props.shown ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-1 opacity-0'}`}
    >
      <div className="flex items-baseline gap-2 px-3 pt-2">
        <span className="font-semibold text-cyan-300">{ticker.symbol}</span>
        {chart && (
          <>
            <span className="tabular-nums text-zinc-100">{formatValue(chart.last, 'num')}</span>
            <span className={`text-xs tabular-nums ${tone(chart.change)}`}>{chart.change === null ? '' : `${formatValue(chart.change, 'signedPct', 2)} 1Y`}</span>
          </>
        )}
        <span className="ml-auto flex items-center gap-1 text-xs">
          {props.onOpen ? (
            <button
              type="button"
              onClick={() => {
                props.close();
                props.onOpen!(ticker);
              }}
              className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              open
            </button>
          ) : (
            <Link href={terminalHref(ticker)} className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
              terminal ↗
            </Link>
          )}
          <button type="button" onClick={props.close} aria-label="Close" className="rounded px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100">
            ×
          </button>
        </span>
      </div>

      <div className="flex items-center gap-1 border-b border-zinc-800 px-2 pb-1.5 pt-1 text-xs">
        <div role="tablist" aria-label={`${ticker.symbol} views`} className="flex gap-1">
          {tabBtn('chart', 'chart')}
          {tabBtn('news', 'news')}
          {tabBtn('order', 'order')}
        </div>
        {orderable && (
          <span className="ml-auto flex gap-1">
            <button type="button" onClick={() => trade('buy')} className="rounded border border-emerald-500/50 px-2 py-0.5 font-semibold text-emerald-400 hover:bg-emerald-500/20">
              buy
            </button>
            <button type="button" onClick={() => trade('sell')} className="rounded border border-red-500/50 px-2 py-0.5 font-semibold text-red-400 hover:bg-red-500/20">
              sell
            </button>
          </span>
        )}
      </div>

      <div className="max-h-[min(26rem,calc(100dvh-8rem))] min-h-[11.5rem] overflow-y-auto px-3 py-2">
        {tab !== 'order' && !signedIn && (
          <p className="text-xs text-zinc-400">
            <Link href={props.loginHref} className="text-amber-300 underline">
              Sign in
            </Link>{' '}
            to load the one-year chart and the news for {ticker.symbol}.
          </p>
        )}

        {tab === 'chart' && signedIn && (
          <>
            {price.status === 'loading' && <p className="animate-pulse py-6 text-center text-xs text-zinc-500">loading the chart…</p>}
            {price.status === 'error' && <p className="py-4 text-xs text-red-400">{price.auth ? 'Your session ended. Sign in again.' : `Chart unavailable: ${price.message}`}</p>}
            {price.status === 'ok' && (chart ? <YearChartView symbol={ticker.symbol} chart={chart} /> : <p className="py-6 text-center text-xs text-zinc-500">No price history for {ticker.symbol}.</p>)}
            {price.status === 'ok' && (
              <p className="pt-1 text-[11px] text-zinc-600">
                Source: {price.body.source ?? 'market data'}
                {price.body.asOf ? ` · ${isoDate(price.body.asOf)}` : ''} · latest daily close, not a live quote
              </p>
            )}
            {headlines.length > 0 && (
              <button type="button" onClick={() => setTab('news')} className="mt-1.5 block w-full truncate text-left text-xs text-zinc-400 hover:text-zinc-100" title={headlines[0].title}>
                <span className="text-zinc-600">{ago(headlines[0].t, now)} </span>
                {headlines[0].title}
              </button>
            )}
          </>
        )}

        {tab === 'news' && signedIn && (
          <>
            {news.status === 'loading' && <p className="animate-pulse py-6 text-center text-xs text-zinc-500">loading headlines…</p>}
            {news.status === 'error' && <p className="py-4 text-xs text-zinc-500">{/no (news|headline)/i.test(news.message) ? `No recent headlines for ${ticker.symbol}.` : `News unavailable: ${news.message}`}</p>}
            {news.status === 'ok' && !headlines.length && <p className="py-4 text-xs text-zinc-500">No recent headlines for {ticker.symbol}.</p>}
            <ul className="space-y-1.5">
              {headlines.map((h, i) => (
                <li key={i} className="text-xs leading-snug">
                  {h.url ? (
                    <a href={h.url} target="_blank" rel="noopener noreferrer" className="text-zinc-200 hover:text-cyan-300 hover:underline">
                      {h.title}
                    </a>
                  ) : (
                    <span className="text-zinc-200">{h.title}</span>
                  )}
                  <span className="block text-[11px] text-zinc-600">
                    {[h.publisher, ago(h.t, now) && `${ago(h.t, now)} ago`].filter(Boolean).join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        {tab === 'order' && (
          <OrderTab ticker={ticker} side={side.side} sideKey={side.key} last={chart?.last ?? null} signedIn={signedIn} loginHref={props.loginHref} flash={props.flash} done={() => setTab('chart')} />
        )}
      </div>
    </div>
  );
}
