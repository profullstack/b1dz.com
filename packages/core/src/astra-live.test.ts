import { describe, expect, it } from 'vitest';
import { ASTRA_KRAKEN_DEFAULT_LIMITS, parseAstraLimits, planAstraOrders, type AstraLimits } from './astra-live.js';

const limits: AstraLimits = { broker: 'alpaca', mode: 'paper', exposureUsd: 1000, dailyUsd: 300, orderUsd: 150, priceBps: 25 };
const target = { 'BTC-USD': 0.5, 'ETH-USD': 0 };
const reference = { 'BTC-USD': 100, 'ETH-USD': 200 };
const quote = { bid: 99.9, ask: 100, minimumQty: 0.01, minimumUsd: 10, qtyStep: 0.01, priceStep: 0.01 };
const quotes = { 'BTC-USD': quote, 'ETH-USD': { ...quote, bid: 200, ask: 200 } };
const empty = { 'BTC-USD': 0, 'ETH-USD': 0 };
const input = { limits, target, reference, quotes, units: empty, available: empty, cash: 1000, spent: 0 };

describe('Astra broker risk limits', () => {
  it('requires explicit caps, supported modes and coherent limits', () => {
    expect(parseAstraLimits(limits)).toEqual(limits);
    expect(parseAstraLimits({ ...limits, dailyUsd: 100 })).toBeNull();
    expect(parseAstraLimits({ ...limits, orderUsd: '150' })).toBeNull();
    expect(parseAstraLimits({ ...limits, priceBps: 101 })).toBeNull();
    expect(parseAstraLimits({ ...limits, broker: 'kraken' })).toBeNull();
    expect(parseAstraLimits({ ...limits, broker: 'kraken', mode: 'live' })).toBeNull();
    expect(parseAstraLimits({ ...limits, mode: 'live' })).toBeNull();
  });

  it('uses Kraken starter limits that can cover both spot pairs when cash and quotes permit', () => {
    const defaults = parseAstraLimits(ASTRA_KRAKEN_DEFAULT_LIMITS);
    expect(defaults).toEqual(ASTRA_KRAKEN_DEFAULT_LIMITS);
    const reference = { 'BTC-USD': 47000, 'ETH-USD': 1500 };
    const quotes = {
      'BTC-USD': { ...quote, minimumQty: 0.00006, qtyStep: 0.00000001, priceStep: 0.1, bid: 46999.9, ask: 47000 },
      'ETH-USD': { ...quote, minimumQty: 0.002, qtyStep: 0.00000001, priceStep: 0.01, bid: 1499.99, ask: 1500 },
    };
    const plans = planAstraOrders({ ...input, limits: defaults!, reference, quotes, target: { 'BTC-USD': 0.5, 'ETH-USD': 0.5 } });
    expect(plans.map(({ symbol }) => symbol)).toEqual(['BTC-USD', 'ETH-USD']);
    expect(plans.every(({ quantity, limitPrice }) => Number(quantity) * Number(limitPrice) <= defaults!.orderUsd)).toBe(true);
  });

  it('caps each buy by order value, available cash, remaining daily budget and total exposure', () => {
    expect(planAstraOrders(input)).toEqual([{ symbol: 'BTC-USD', side: 'buy', quantity: '1.5', limitPrice: '100' }]);
    expect(planAstraOrders({ ...input, spent: 285 })[0]?.quantity).toBe('0.15');
    expect(planAstraOrders({ ...input, cash: 50 })[0]?.quantity).toBe('0.49');
    const holdings = { 'BTC-USD': 0, 'ETH-USD': 4.8 };
    expect(planAstraOrders({ ...input, units: holdings, available: holdings }).find(({ side }) => side === 'buy')?.quantity).toBe('0.39');
    expect(planAstraOrders({ ...input, spent: 300 })).toEqual([]);
  });

  it('does not depart from the price limit or sell unrelated broker holdings', () => {
    expect(planAstraOrders({ ...input, reference: { ...reference, 'BTC-USD': 95 } })).toEqual([]);
    const available = { 'BTC-USD': 20, 'ETH-USD': 20 };
    expect(planAstraOrders({ ...input, target: empty, available })).toEqual([]);
    expect(planAstraOrders({ ...input, target: empty, units: { ...empty, 'BTC-USD': 0.33 }, available })).toEqual([
      { symbol: 'BTC-USD', side: 'sell', quantity: '0.33', limitPrice: '99.9' },
    ]);
  });
});
