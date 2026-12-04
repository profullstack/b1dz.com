'use client';

/**
 * <Ticker>: a highlighted ticker symbol. Hovering it (or focusing it, or
 * tapping it on a touch screen) fades in a card with the one-year chart, the
 * latest headlines, and buy / sell buttons that open the order ticket on the
 * card's Order tab.
 *
 * <TickerProvider> owns the single card for a page. A <Ticker> outside a
 * provider is still highlighted; it just has no card.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { resolveTicker, type TickerRef } from './logic';
import { TickerCard, type CardTab } from './ticker-card';

const OPEN_MS = 280;
const SWITCH_MS = 120;
const CLOSE_MS = 220;
const FADE_MS = 150;

interface Target {
  ticker: TickerRef;
  rect: { left: number; top: number; width: number; height: number };
  tab: CardTab;
  /** Changes on every open so the card resets its tabs. */
  key: number;
}

interface Api {
  hover(ticker: TickerRef, el: HTMLElement): void;
  leave(): void;
  /** Open at once and keep open until dismissed (tap, keyboard). */
  pin(ticker: TickerRef, el: HTMLElement, focus?: boolean): void;
  close(): void;
}

const TickerContext = createContext<Api | null>(null);

export function TickerProvider(props: {
  signedIn: boolean;
  /** Where "sign in" on the card goes. */
  loginHref?: string;
  /** Open a ticker in place (the terminal jumps to its dashboard). Without it the card links to /terminal. */
  onOpen?: (ticker: TickerRef) => void;
  flash?: (text: string) => void;
  children: ReactNode;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const [shown, setShown] = useState(false);
  const [mounted, setMounted] = useState(false);
  const pinned = useRef(false);
  const focusCard = useRef(false);
  const timer = useRef<number | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const targetRef = useRef<Target | null>(null);
  targetRef.current = target;
  const shownRef = useRef(false);
  shownRef.current = shown;
  const seq = useRef(0);

  useEffect(() => setMounted(true), []);

  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const rectOf = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  const open = useCallback((ticker: TickerRef, el: HTMLElement) => {
    setTarget({ ticker, rect: rectOf(el), tab: 'chart', key: ++seq.current });
    // Next frame, so the card is painted transparent first and the fade runs.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => setShown(true)));
  }, []);

  const close = useCallback(() => {
    clear();
    pinned.current = false;
    setShown(false);
    timer.current = window.setTimeout(() => setTarget(null), FADE_MS + 20);
  }, []);

  const hover = useCallback(
    (ticker: TickerRef, el: HTMLElement) => {
      const cur = targetRef.current;
      if (cur && shownRef.current && cur.ticker.symbol === ticker.symbol) return clear();
      // A card the user is working in (an order half filled) does not jump to another ticker.
      if (pinned.current) return;
      clear();
      timer.current = window.setTimeout(() => open(ticker, el), cur && shownRef.current ? SWITCH_MS : OPEN_MS);
    },
    [open],
  );

  const leave = useCallback(() => {
    clear();
    if (pinned.current || !targetRef.current) return;
    timer.current = window.setTimeout(close, CLOSE_MS);
  }, [close]);

  const pin = useCallback(
    (ticker: TickerRef, el: HTMLElement, focus = false) => {
      clear();
      pinned.current = true;
      focusCard.current = focus;
      open(ticker, el);
    },
    [open],
  );

  // Pinned cards close on Escape or a press outside; an unpinned one also closes when the page scrolls under it.
  useEffect(() => {
    if (!target) return;
    const inside = (n: EventTarget | null) => n instanceof Node && !!card.current?.contains(n);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onDown = (e: PointerEvent) => {
      if (inside(e.target)) pinned.current = true;
      else if (!(e.target instanceof Element && e.target.closest('[data-ticker]'))) close();
    };
    const onScroll = (e: Event) => {
      if (!pinned.current && !inside(e.target)) close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [target, close]);

  useEffect(() => {
    if (shown && focusCard.current) {
      focusCard.current = false;
      card.current?.focus();
    }
  }, [shown]);

  useEffect(() => clear, []);

  const api = useMemo<Api>(() => ({ hover, leave, pin, close }), [hover, leave, pin, close]);

  return (
    <TickerContext.Provider value={api}>
      {props.children}
      {mounted &&
        target &&
        createPortal(
          <TickerCard
            key={target.key}
            ref={card}
            ticker={target.ticker}
            anchor={target.rect}
            shown={shown}
            fadeMs={FADE_MS}
            signedIn={props.signedIn}
            loginHref={props.loginHref ?? '/login'}
            onOpen={props.onOpen}
            flash={props.flash}
            onPointerEnter={clear}
            onPointerLeave={leave}
            onInteract={() => {
              pinned.current = true;
            }}
            close={close}
          />,
          document.body,
        )}
    </TickerContext.Provider>
  );
}

const CHIP =
  'cursor-pointer rounded-sm bg-cyan-400/10 px-1 text-cyan-300 ring-1 ring-inset ring-cyan-400/25 transition-colors hover:bg-cyan-400/25 hover:text-cyan-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-cyan-300';

/**
 * A highlighted ticker. `symbol` is the ticker text (NVDA, BTC-USD); `crypto`
 * marks a crypto surface, where a bare BTC means the coin. Text that is not a
 * ticker is rendered as it came.
 */
export function Ticker(props: {
  symbol: string;
  crypto?: boolean;
  /** What a click does. Without it the chip only opens its card. */
  onClick?: () => void;
  className?: string;
  title?: string;
  children?: ReactNode;
}) {
  const api = useContext(TickerContext);
  const ticker = useMemo(() => resolveTicker(props.symbol, { crypto: props.crypto }), [props.symbol, props.crypto]);
  const touch = useRef(false);
  const label = props.children ?? props.symbol;
  if (!ticker) return <>{label}</>;

  const cls = `${CHIP} ${props.className ?? ''}`;
  if (!api) return <span className={cls}>{label}</span>;

  const handlers = {
    'data-ticker': ticker.symbol,
    'aria-haspopup': 'dialog' as const,
    title: props.title,
    className: cls,
    onPointerDown: (e: { pointerType: string }) => {
      touch.current = e.pointerType === 'touch';
    },
    onPointerEnter: (e: { pointerType: string; currentTarget: HTMLElement }) => {
      if (e.pointerType !== 'touch') api.hover(ticker, e.currentTarget);
    },
    onPointerLeave: () => api.leave(),
    onFocus: (e: { currentTarget: HTMLElement }) => {
      if (!touch.current && e.currentTarget.matches(':focus-visible')) api.hover(ticker, e.currentTarget);
    },
    onBlur: () => api.leave(),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'ArrowDown' || (!props.onClick && (e.key === 'Enter' || e.key === ' '))) {
        e.preventDefault();
        e.stopPropagation();
        api.pin(ticker, e.currentTarget, true);
      }
    },
    onClick: (e: { currentTarget: HTMLElement; preventDefault(): void; stopPropagation(): void }) => {
      // No hover on a touch screen: the first tap shows the card, and the card has the "open" link.
      if (touch.current) {
        touch.current = false;
        e.preventDefault();
        e.stopPropagation();
        return api.pin(ticker, e.currentTarget);
      }
      if (props.onClick) {
        api.close();
        props.onClick();
      }
    },
  };

  return props.onClick ? (
    <button type="button" {...handlers}>
      {label}
    </button>
  ) : (
    <span role="button" tabIndex={0} {...handlers}>
      {label}
    </span>
  );
}
