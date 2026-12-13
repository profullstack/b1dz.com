import { PAPER_SYMBOLS, type PaperPortfolio, type PaperPreset } from '@b1dz/core/astra-paper';

export interface PaperAlert { key: string; title: string; body: string }

export function paperCheckAlerts(preset: PaperPreset, before: PaperPortfolio, after: PaperPortfolio): PaperAlert[] {
  const key = `astra-paper:${preset.id}:${before.startedAt}`;
  if (!after.enabled) return [{
    key: `${key}:access:${before.agent?.checkedAt ?? before.cursorDay}`,
    title: `${preset.name} paused`,
    body: 'Your Astra Trading access expired. Renew access and enable the strategy to resume paper trading.',
  }];

  const alerts: PaperAlert[] = [];
  const fillCount = after.fillCount - before.fillCount;
  if (fillCount > 0) {
    alerts.push({
      key: `${key}:fills:${after.fillCount}`,
      title: `${preset.name} recorded ${fillCount} paper ${fillCount === 1 ? 'fill' : 'fills'}`,
      body: after.fills.slice(-Math.min(fillCount, 4)).map(({ symbol, side, notional }) =>
        `${side === 'buy' ? 'Bought' : 'Sold'} ${symbol.split('-')[0]} for $${notional.toFixed(2)} in simulation.`,
      ).join(' '),
    });
  }

  const previous = before.agent;
  const next = after.agent;
  if (next && next.status !== previous?.status && (previous || next.status === 'waiting-for-data')) {
    const waiting = next.status === 'waiting-for-data';
    alerts.push({
      key: `${key}:feed:${next.checkedAt}`,
      title: `${preset.name} ${waiting ? 'is waiting for Kraken data' : 'resumed checking Kraken prices'}`,
      body: waiting ? 'The agent is waiting for a complete daily candle before it can simulate another order.'
        : 'Kraken daily candles are available again.',
    });
  }

  const weights = next?.targets;
  const lastWeights = before.lastAlertTargets ?? previous?.targets;
  if (weights && lastWeights && PAPER_SYMBOLS.some((symbol) => weights[symbol] !== lastWeights[symbol])) {
    alerts.push({
      key: `${key}:target:${next?.signalDay}`,
      title: `${preset.name} changed its paper allocation`,
      body: `Next targets are ${weights['BTC-USD'] * 100}% BTC, ${weights['ETH-USD'] * 100}% ETH and ${(1 - weights['BTC-USD'] - weights['ETH-USD']) * 100}% cash.`,
    });
  }
  return alerts;
}
