export const PAPER_DAY_MS = 86_400_000;
export const PAPER_BANKROLL = 10_000;
export const PAPER_FEE = 0.002;
export const PAPER_SYMBOLS = ['BTC-USD', 'ETH-USD'] as const;
export type PaperSymbol = (typeof PAPER_SYMBOLS)[number];
type PairValues = Record<PaperSymbol, number>;

export const ASTRA_PAPER_PRESETS = [
  { id: 'crypto-trend', name: '50-day Crypto Trend', lookback: 50, cadence: 'daily', lesson: 'strategies/crypto/crypto-trend-following.md', summary: 'Up to half the portfolio in each asset above its 50-day moving average.' },
  { id: 'absolute-momentum', name: '90-day Absolute Momentum', lookback: 90, cadence: 'weekly', lesson: 'strategies/multi-asset/time-series-momentum.md', summary: 'Use Monday’s close to allocate up to half to each asset with a positive 90-day return.' },
  { id: 'dual-momentum', name: '90-day Dual Momentum', lookback: 90, cadence: 'weekly', lesson: 'strategies/multi-asset/dual-momentum.md', summary: 'Use Monday’s close to allocate up to half to the stronger asset if its 90-day return is positive.' },
] as const;

export type PaperPreset = (typeof ASTRA_PAPER_PRESETS)[number];
export type PaperPresetId = PaperPreset['id'];

export const paperSourceId = (id: PaperPresetId) => `astra-paper:${id}`;

export interface PaperBar { day: number; prices: PairValues }
export interface PaperFill { day: number; symbol: PaperSymbol; side: 'buy' | 'sell'; notional: number; fee: number; price: number }
export interface PaperAgentStatus {
  checkedAt: number;
  nextCloseAt: number;
  signalDay: number | null;
  status: 'watching' | 'waiting-for-data';
  targets: PairValues | null;
}
export interface PaperPortfolio {
  enabled: boolean;
  startedAt: number;
  cursorDay: number;
  pricedDay: number | null;
  cash: number;
  units: PairValues;
  prices: PairValues;
  peakEquity: number;
  maxDrawdown: number;
  totalFees: number;
  fillCount: number;
  fills: PaperFill[];
  lastSignalDay: number | null;
  agent?: PaperAgentStatus;
  lastAlertTargets?: PairValues;
}

interface DailyClose { ts: number; close: number }

export function utcDay(ts: number): number {
  return Math.floor(ts / PAPER_DAY_MS) * PAPER_DAY_MS;
}

export function completedPaperBars(bitcoin: DailyClose[], ether: DailyClose[], now: number): PaperBar[] {
  const end = utcDay(now);
  const completed = (rows: DailyClose[]) => new Map(rows
    .filter(({ ts, close }) => Number.isFinite(ts) && Number.isFinite(close) && close > 0 && utcDay(ts) < end)
    .map(({ ts, close }) => [utcDay(ts), close]));
  const btc = completed(bitcoin);
  const eth = completed(ether);
  return [...btc.keys()].filter((day) => eth.has(day)).sort((a, b) => a - b).map((day) => ({
    day,
    prices: { 'BTC-USD': btc.get(day)!, 'ETH-USD': eth.get(day)! },
  }));
}

export function openPaperPortfolio(now: number): PaperPortfolio {
  return {
    enabled: true, startedAt: now, cursorDay: utcDay(now) - PAPER_DAY_MS, pricedDay: null,
    cash: PAPER_BANKROLL, units: { 'BTC-USD': 0, 'ETH-USD': 0 }, prices: { 'BTC-USD': 0, 'ETH-USD': 0 },
    peakEquity: PAPER_BANKROLL, maxDrawdown: 0, totalFees: 0, fillCount: 0, fills: [], lastSignalDay: null,
  };
}

export function resumePaperPortfolio(state: PaperPortfolio, now: number): PaperPortfolio {
  if (state.enabled) return state;
  return { ...state, enabled: true, cursorDay: utcDay(now) - PAPER_DAY_MS, lastSignalDay: null, agent: undefined };
}

export function paperEquity(state: PaperPortfolio): number {
  return state.cash + state.units['BTC-USD'] * state.prices['BTC-USD'] + state.units['ETH-USD'] * state.prices['ETH-USD'];
}

function targetWeights(preset: PaperPreset, bars: PaperBar[], index: number): PairValues {
  const close = bars[index]!.prices;
  if (preset.id === 'crypto-trend') {
    const window = bars.slice(index + 1 - preset.lookback, index + 1);
    const weight = (symbol: PaperSymbol) => close[symbol] > window.reduce((total, bar) => total + bar.prices[symbol], 0) / window.length ? 0.5 : 0;
    return { 'BTC-USD': weight('BTC-USD'), 'ETH-USD': weight('ETH-USD') };
  }
  const before = bars[index - preset.lookback]!.prices;
  const btc = close['BTC-USD'] / before['BTC-USD'] - 1;
  const eth = close['ETH-USD'] / before['ETH-USD'] - 1;
  if (preset.id === 'absolute-momentum') return { 'BTC-USD': btc > 0 ? 0.5 : 0, 'ETH-USD': eth > 0 ? 0.5 : 0 };
  return { 'BTC-USD': btc > 0 && btc >= eth ? 0.5 : 0, 'ETH-USD': eth > 0 && eth > btc ? 0.5 : 0 };
}

function willRebalance(preset: PaperPreset, lastSignalDay: number | null, signalDay: number): boolean {
  return preset.cadence === 'daily' || lastSignalDay === null || new Date(signalDay).getUTCDay() === 1;
}

function rebalance(state: PaperPortfolio, weights: PairValues, fill: PaperBar): void {
  const value = paperEquity(state);
  const change = (symbol: PaperSymbol) => value * weights[symbol] - state.units[symbol] * fill.prices[symbol];
  const deltas = { 'BTC-USD': change('BTC-USD'), 'ETH-USD': change('ETH-USD') };

  const record = (symbol: PaperSymbol, side: PaperFill['side'], notional: number) => {
    const price = fill.prices[symbol];
    const fee = notional * PAPER_FEE;
    if (side === 'buy') {
      state.units[symbol] += notional / price;
      state.cash -= notional + fee;
    } else {
      state.units[symbol] = Math.max(0, state.units[symbol] - notional / price);
      state.cash += notional - fee;
    }
    state.totalFees += fee;
    state.fillCount++;
    state.fills.push({ day: fill.day, symbol, side, notional, fee, price });
  };

  for (const symbol of PAPER_SYMBOLS) {
    if (deltas[symbol] <= -1 || (weights[symbol] === 0 && deltas[symbol] < 0)) record(symbol, 'sell', -deltas[symbol]);
  }
  const requested = PAPER_SYMBOLS.reduce((total, symbol) => total + Math.max(0, deltas[symbol]), 0);
  const scale = requested > 0 ? Math.min(1, state.cash / (requested * (1 + PAPER_FEE))) : 0;
  for (const symbol of PAPER_SYMBOLS) {
    const buy = deltas[symbol] * scale;
    if (buy >= 1) record(symbol, 'buy', buy);
  }
  state.cash = Math.max(0, state.cash);
  state.fills = state.fills.slice(-30);
}

/** Signals use the previous completed UTC candle. Fills use the next close. */
export function advancePaperPortfolio(preset: PaperPreset, state: PaperPortfolio, bars: PaperBar[]): PaperPortfolio {
  if (!state.enabled) return state;
  const next = { ...state, units: { ...state.units }, fills: [...state.fills] };
  const start = bars.findIndex((bar) => bar.day > state.cursorDay);
  if (start < 0) return state;

  for (let index = start; index < bars.length; index++) {
    const fill = bars[index]!;
    const signalIndex = index - 1;
    const historyStart = bars[signalIndex - preset.lookback];
    if (fill.day !== next.cursorDay + PAPER_DAY_MS || !historyStart || fill.day - historyStart.day !== (preset.lookback + 1) * PAPER_DAY_MS) break;
    const signalDay = bars[signalIndex]!.day;
    next.cursorDay = fill.day;
    next.pricedDay = fill.day;
    next.prices = fill.prices;
    if (willRebalance(preset, next.lastSignalDay, signalDay)) {
      rebalance(next, targetWeights(preset, bars, signalIndex), fill);
      next.lastSignalDay = signalDay;
    }
    const equity = paperEquity(next);
    next.peakEquity = Math.max(next.peakEquity, equity);
    next.maxDrawdown = Math.max(next.maxDrawdown, 1 - equity / next.peakEquity);
  }

  return next.cursorDay === state.cursorDay ? state : next;
}

/** Inspect the next signal after settling any completed paper fills. */
export function checkPaperAgent(preset: PaperPreset, state: PaperPortfolio, bars: PaperBar[], now: number): PaperPortfolio {
  if (!state.enabled) return state;
  const next = advancePaperPortfolio(preset, state, bars);
  const yesterday = utcDay(now) - PAPER_DAY_MS;
  const latestIndex = bars.length - 1;
  const first = bars[latestIndex - preset.lookback];
  const current = next.cursorDay === yesterday && bars[latestIndex]?.day === yesterday && first?.day === yesterday - preset.lookback * PAPER_DAY_MS;
  return {
    ...next,
    agent: {
      checkedAt: now,
      nextCloseAt: utcDay(now) + PAPER_DAY_MS,
      signalDay: current ? yesterday : null,
      status: current ? 'watching' : 'waiting-for-data',
      targets: current && willRebalance(preset, next.lastSignalDay, yesterday) ? targetWeights(preset, bars, latestIndex) : null,
    },
  };
}
