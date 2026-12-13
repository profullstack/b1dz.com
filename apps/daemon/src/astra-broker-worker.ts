import type { SupabaseClient } from '@supabase/supabase-js';
import { astraBrokerAvailable, planAstraOrders, type AstraBroker, type AstraMode } from '@b1dz/core/astra-live';
import { ASTRA_PAPER_PRESETS, PAPER_DAY_MS, PAPER_SYMBOLS, checkPaperAgent, openPaperPortfolio, utcDay, type PaperBar, type PaperSymbol } from '@b1dz/core/astra-paper';
import { paperEntitledUsers } from '@b1dz/storage-supabase/astra-paper';
import { astraExecutionBroker } from './astra-brokers.js';

interface Profile {
  user_id: string;
  broker: AstraBroker;
  mode: AstraMode;
  enabled: boolean;
  linked_account: string | null;
  order_usd: number;
  exposure_usd: number;
  daily_usd: number;
  price_bps: number;
  updated_at: string;
}
interface Order {
  id: string;
  symbol: PaperSymbol;
  status: 'pending' | 'filled' | 'unfilled';
  broker_order_id: string | null;
  reserved_usd: number;
  signal_day: string;
  created_at: string;
}

const strategy = ASTRA_PAPER_PRESETS[0];
const latest = <T>(result: { data: T; error: { message: string } | null }) => {
  if (result.error) throw new Error(result.error.message);
  return result.data;
};

export async function runAstraBrokerProfile(
  db: SupabaseClient, profile: Profile, loadMarket: () => Promise<PaperBar[]>,
  canSubmit: boolean, now: number, connect = astraExecutionBroker,
) {
  const sessionDay = new Date(utcDay(now) - PAPER_DAY_MS).toISOString().slice(0, 10);
  const base = () => db.from('astra_broker_orders').select('id, symbol, status, broker_order_id, reserved_usd, signal_day, created_at')
    .eq('user_id', profile.user_id).eq('broker', profile.broker).eq('mode', profile.mode);
  const orders = latest(await base().or(`status.eq.pending,signal_day.eq.${sessionDay}`).returns<Order[]>()) ?? [];
  const pending = orders.find((order) => order.status === 'pending');
  if (!pending && (!canSubmit || !profile.enabled || !astraBrokerAvailable(profile.broker, profile.mode, profile.user_id))) return;

  const adapter = await connect(profile.user_id, profile.broker, profile.mode);
  if (!adapter) return;
  const account = await adapter.account();
  if (profile.linked_account && profile.linked_account !== account.key) return;

  if (pending) {
    const settled = await adapter.settled(pending.id, pending.broker_order_id);
    if (settled) {
      latest(await db.rpc('settle_astra_order', {
        order_id: pending.id, broker_id: settled.id, filled_units: settled.quantity, filled_usd: settled.dollars, venue_fee_usd: settled.fee,
      }));
    } else if (now - Date.parse(pending.created_at) > 2 * 60_000) {
      const notice = await db.from('pf_messages').insert({
        user_id: profile.user_id,
        key: `astra-broker:${pending.id}:pending`,
        kind: 'alert',
        title: 'Astra is waiting for the broker to confirm an order',
        body: 'New automated broker orders are paused until this order is reconciled.',
        href: '/astra-trading?view=paper#broker-automation',
        cta: 'View broker activity',
      });
      if (notice.error?.code !== '23505') latest(notice);
    }
    return;
  }

  const entitled = await paperEntitledUsers(db, [profile.user_id], now);
  if (!entitled.has(profile.user_id)) return;
  const bars = await loadMarket();
  const signal = checkPaperAgent(strategy, openPaperPortfolio(now), bars, now).agent;
  if (!signal?.targets || bars.at(-1)?.day !== utcDay(now) - PAPER_DAY_MS) return;
  const [btc, eth, positions] = await Promise.all([
    adapter.quote('BTC-USD'), adapter.quote('ETH-USD'),
    db.from('astra_broker_positions').select('symbol, quantity').eq('user_id', profile.user_id)
      .eq('broker', profile.broker).eq('mode', profile.mode).returns<{ symbol: PaperSymbol; quantity: number }[]>(),
  ]);
  const inventory = latest(positions) ?? [];
  const units = (asset: PaperSymbol) => Number(inventory.find(({ symbol }) => symbol === asset)?.quantity ?? 0);
  // Trading is limited to verified holdings attributed to this agent.
  if (PAPER_SYMBOLS.some((symbol) => !Number.isFinite(account.units[symbol]) || account.units[symbol] < units(symbol) - 1e-10)) return;

  const quotes = { 'BTC-USD': btc, 'ETH-USD': eth };
  const plans = planAstraOrders({
    limits: {
      broker: profile.broker, mode: profile.mode, orderUsd: profile.order_usd,
      exposureUsd: profile.exposure_usd, dailyUsd: profile.daily_usd, priceBps: profile.price_bps,
    },
    target: signal.targets, reference: bars.at(-1)!.prices, quotes,
    units: { 'BTC-USD': units('BTC-USD'), 'ETH-USD': units('ETH-USD') },
    available: account.units, cash: account.cash, spent: orders.reduce((sum, row) => sum + Number(row.reserved_usd), 0),
  });
  const plan = plans.find(({ symbol }) => !orders.some((order) => order.symbol === symbol));
  if (!plan) return;
  const reference = plan.side === 'buy' ? Number(plan.limitPrice) : quotes[plan.symbol].ask;
  const riskUsd = Math.ceil(Number(plan.quantity) * reference * 100) / 100;
  const reserved = latest(await db.rpc('reserve_astra_order', {
    account_id: profile.user_id, profile_at: profile.updated_at, account_key: account.key, asset: plan.symbol,
    direction: plan.side, candle: sessionDay, units: plan.quantity, limit_price: plan.limitPrice, risk_usd: riskUsd,
  })) as string | null;
  if (!reserved) return;

  // Once reserved, an uncertain response is reconciled with the exchange using
  // the client order ID. Never retry submission or guess whether a fill occurred.
  const id = await adapter.submit(plan, reserved);
  latest(await db.from('astra_broker_orders').update({ broker_order_id: id }).eq('id', reserved).eq('status', 'pending'));
}

export async function checkAstraBrokerAutomation(db: SupabaseClient, market: (now: number) => Promise<PaperBar[]>, now = Date.now()) {
  const canSubmit = now - utcDay(now) < 30 * 60_000;
  const pending = latest(await db.from('astra_broker_orders').select('user_id').eq('status', 'pending').limit(100)) ?? [];
  if (!canSubmit && !pending.length) return;
  let prices: Promise<PaperBar[]> | undefined;
  const loadMarket = () => prices ??= market(now);

  const ids = [...new Set(pending.map((row) => row.user_id))];
  const query = db.from('astra_broker_profiles').select('*');
  const profiles = canSubmit ? (ids.length ? query.or(`enabled.eq.true,user_id.in.(${ids.join(',')})`) : query.eq('enabled', true))
    : query.in('user_id', ids);
  for (const profile of latest(await profiles.order('user_id').returns<Profile[]>()) ?? []) {
    try { await runAstraBrokerProfile(db, profile, loadMarket, canSubmit, now); }
    catch (error) {
      // A broker failure must leave any reserved order pending.
      console.warn('[astra-broker] order check failed:', (error as { statusCode?: number }).statusCode ?? 'broker or storage unavailable');
    }
  }
}
