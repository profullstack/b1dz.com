import { PAPER_SYMBOLS, type PaperSymbol } from './astra-paper.js';

export type AstraBroker = 'kraken' | 'alpaca';
export const ASTRA_KRAKEN_ORDER_CAP_USD = 100;

export type AstraMode = 'paper' | 'live';
export type AstraKrakenStatus = 'missing-keys' | 'locked' | 'configured' | 'managed' | 'ready' | 'permissions' | 'broker-error' | 'offline';

export interface AstraLimits {
  broker: AstraBroker;
  mode: AstraMode;
  orderUsd: number;
  exposureUsd: number;
  dailyUsd: number;
  priceBps: number;
}

export const ASTRA_KRAKEN_DEFAULT_LIMITS: Readonly<AstraLimits> = {
  broker: 'kraken', mode: 'live', orderUsd: 25, exposureUsd: 100, dailyUsd: 50, priceBps: 50,
};

export function astraBrokerSupported(broker: unknown, mode: unknown): boolean {
  return (broker === 'alpaca' && mode === 'paper') || (broker === 'kraken' && mode === 'live');
}

export function parseAstraLimits(input: unknown): AstraLimits | null {
  if (!input || typeof input !== 'object') return null;
  const { broker, mode, orderUsd, exposureUsd, dailyUsd, priceBps } = input as AstraLimits;
  if (!astraBrokerSupported(broker, mode)) return null;
  if (![orderUsd, exposureUsd, dailyUsd, priceBps].every(Number.isSafeInteger)) return null;
  const maxOrder = broker === 'kraken' ? ASTRA_KRAKEN_ORDER_CAP_USD : 100_000;
  if (orderUsd < 10 || orderUsd > maxOrder || exposureUsd < orderUsd || exposureUsd > 100_000
    || dailyUsd < orderUsd || dailyUsd > 100_000 || priceBps < 1 || priceBps > 100) return null;
  return { broker, mode, orderUsd, exposureUsd, dailyUsd, priceBps };
}

export interface AstraQuote {
  bid: number;
  ask: number;
  minimumQty: number;
  minimumUsd: number;
  qtyStep: number;
  priceStep: number;
}
export interface AstraOrderPlan {
  symbol: PaperSymbol;
  side: 'buy' | 'sell';
  quantity: string;
  limitPrice: string;
}
type ByAsset<T> = Record<PaperSymbol, T>;
const decimal = (value: number) => value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');

export function planAstraOrders(input: {
  limits: AstraLimits;
  target: ByAsset<number>;
  reference: ByAsset<number>;
  quotes: ByAsset<AstraQuote>;
  units: ByAsset<number>;
  available: ByAsset<number>;
  cash: number;
  spent: number;
}): AstraOrderPlan[] {
  const { limits, reference, target, quotes, units, available } = input;
  const exposure = PAPER_SYMBOLS.reduce((total, symbol) => total + units[symbol] * quotes[symbol].ask, 0);
  if (!Number.isFinite(exposure) || !Number.isFinite(input.cash) || !Number.isFinite(input.spent)) return [];
  const budget = Math.min(limits.orderUsd, limits.dailyUsd - input.spent);
  const orders: AstraOrderPlan[] = [];
  for (const symbol of PAPER_SYMBOLS) {
    const { bid, ask, minimumQty, minimumUsd, qtyStep, priceStep } = quotes[symbol];
    if (![bid, ask, minimumQty, qtyStep, priceStep, reference[symbol]].every((n) => Number.isFinite(n) && n > 0)
      || ask < bid || !Number.isFinite(available[symbol])) continue;
    const delta = limits.exposureUsd * target[symbol] - units[symbol] * ask;
    const buy = delta > 0;
    const bound = buy ? reference[symbol] * (1 + limits.priceBps / 10_000) : reference[symbol] * (1 - limits.priceBps / 10_000);
    if (buy ? ask > bound : bid < bound) continue;
    const price = Number(decimal(buy ? Math.ceil(ask / priceStep - 1e-9) * priceStep : Math.floor(bid / priceStep + 1e-9) * priceStep));
    if ((buy ? price < ask || price > bound : price > bid || price < bound) || price <= 0) continue;
    // Reserve room for quote-denominated exchange fees on buys. Sell caps use
    // the ask, since an IOC can execute above a sell limit.
    const buyRoom = Math.min(input.cash, limits.exposureUsd - exposure) / 1.01;
    const dollars = Math.min(Math.abs(delta), budget, buy ? buyRoom : Infinity);
    const quantity = Math.min(dollars / (buy ? price : ask), buy ? Infinity : Math.min(units[symbol], available[symbol]));
    const rounded = Number(decimal(Math.floor(quantity / qtyStep) * qtyStep));
    if (!(rounded >= minimumQty && rounded * price >= minimumUsd && rounded * price > 0)) continue;
    if (rounded * (buy ? price : ask) > budget + 1e-9 || rounded > quantity + 1e-12) continue;
    orders.push({ symbol, side: buy ? 'buy' : 'sell', quantity: decimal(rounded), limitPrice: decimal(price) });
  }
  return orders.sort((a, b) => Number(a.side === 'buy') - Number(b.side === 'buy'));
}
