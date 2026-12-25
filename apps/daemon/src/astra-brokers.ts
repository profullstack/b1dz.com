import { createHash } from 'node:crypto';
import { AlpacaApiError, AlpacaClient } from '@b1dz/source-alpaca';
import {
  getKrakenAvailableBalances, getKrakenKeyPermissions, getKrakenPairDecimals, getKrakenPairMinVolume, getKrakenSettledOrder,
  placeOrder, type KrakenCredentials,
} from '@b1dz/source-crypto-arb';
import type { AstraBroker, AstraKrakenStatus, AstraMode, AstraOrderPlan, AstraQuote } from '@b1dz/core/astra-live';
import type { PaperSymbol } from '@b1dz/core/astra-paper';
import { forgetRememberedKraken, getKrakenAccess, readRememberedKraken, saveRememberedKraken, type KrakenAccess } from './astra-kraken-access.js';
import { refreshOauthTokens } from './brokers.js';
import { loadUserConfigState } from './user-config.js';

type Assets<T> = Record<PaperSymbol, T>;
type Fill = { id: string; quantity: string; dollars: string; fee: string };

export interface AstraExecutionBroker {
  account(): Promise<{ key: string; cash: number; units: Assets<number> }>;
  quote(symbol: PaperSymbol): Promise<AstraQuote>;
  submit(plan: AstraOrderPlan, id: string): Promise<string>;
  settled(id: string, brokerId?: string | null): Promise<Fill | null>;
}
const krakenPair = (symbol: PaperSymbol) => symbol === 'BTC-USD' ? 'XBTUSD' : 'ETHUSD';
const alpacaPair = (symbol: PaperSymbol) => symbol.replace('-', '/');

function krakenBroker(credentials: KrakenCredentials): AstraExecutionBroker {
  return {
    async account() {
      const balances = await getKrakenAvailableBalances(credentials);
      const available = (...keys: string[]) => {
        const balance = keys.map((key) => balances[key]).find(Boolean);
        return balance ? Number(balance.balance) - Number(balance.hold_trade) : 0;
      };
      return {
        key: createHash('sha256').update(credentials.key).digest('hex'),
        cash: available('ZUSD', 'USD'),
        units: { 'BTC-USD': available('XXBT', 'XBT', 'BTC'), 'ETH-USD': available('XETH', 'ETH') },
      };
    },
    async quote(symbol) {
      const pair = krakenPair(symbol);
      const [response, dimensions, minimum] = await Promise.all([
        fetch(`https://api.kraken.com/0/public/Ticker?pair=${pair}`, { signal: AbortSignal.timeout(8000) }),
        getKrakenPairDecimals(pair), getKrakenPairMinVolume(pair),
      ]);
      if (!response.ok || !dimensions || minimum === null) throw new Error('Kraken quote unavailable');
      const data = await response.json() as { error: string[]; result: Record<string, { a: string[]; b: string[] }> };
      const price = Object.values(data.result ?? {})[0];
      if (data.error.length || !price) throw new Error('Kraken quote unavailable');
      return {
        ask: Number(price.a[0]), bid: Number(price.b[0]), minimumQty: minimum, minimumUsd: 1,
        qtyStep: 10 ** -dimensions.volume, priceStep: 10 ** -dimensions.price,
      };
    },
    async submit(plan, id) {
      const result = await placeOrder({
        pair: krakenPair(plan.symbol), type: plan.side, ordertype: 'limit', timeinforce: 'IOC',
        volume: plan.quantity, price: plan.limitPrice, clientOrderId: id, feeInQuote: true,
        deadline: new Date(Date.now() + 12_000).toISOString(),
      }, credentials);
      if (!result.txid[0]) throw new Error('Kraken order acknowledgement unavailable');
      return result.txid[0];
    },
    settled: (id, orderId) => getKrakenSettledOrder(credentials, id, orderId),
  };
}

function alpacaPaperBroker(client: AlpacaClient): AstraExecutionBroker {
  return {
    async account() {
      const [account, positions] = await Promise.all([client.account(), client.positions()]);
      if (!account.id || account.trading_blocked || account.currency !== 'USD') throw new Error('Alpaca account unavailable');
      const position = (symbol: PaperSymbol) => positions.find((row) => row.symbol.replace('/', '') === symbol.replace('-', ''));
      return {
        key: account.id, cash: Number(account.cash),
        units: { 'BTC-USD': Number(position('BTC-USD')?.qty ?? 0), 'ETH-USD': Number(position('ETH-USD')?.qty ?? 0) },
      };
    },
    async quote(symbol) {
      const pair = alpacaPair(symbol);
      const [quote, asset] = await Promise.all([client.cryptoQuote(pair), client.cryptoAsset(pair)]);
      if (!quote || !asset.tradable || !(Date.now() - Date.parse(quote.t) < 60_000)) throw new Error('Alpaca crypto quote unavailable');
      return {
        ask: quote.ap, bid: quote.bp, minimumQty: Number(asset.min_order_size), minimumUsd: 10,
        qtyStep: Number(asset.min_trade_increment), priceStep: Number(asset.price_increment),
      };
    },
    async submit(plan, id) {
      const result = await client.placeOrder({
        symbol: alpacaPair(plan.symbol), side: plan.side, qty: plan.quantity, type: 'limit',
        limit_price: plan.limitPrice, time_in_force: 'ioc', client_order_id: id,
      });
      if (!result.id) throw new Error('Alpaca order acknowledgement unavailable');
      return result.id;
    },
    async settled(id, orderId) {
      const order = await (orderId ? client.getOrder(orderId) : client.getOrderByClientId(id)).catch((error: unknown) => {
        if (error instanceof AlpacaApiError && error.statusCode === 404) return null;
        throw error;
      });
      if (!order || !['filled', 'canceled', 'expired', 'rejected'].includes(order.status)) return null;
      return { id: order.id, quantity: order.filled_qty, dollars: String(Number(order.filled_qty) * Number(order.filled_avg_price)), fee: '0' };
    },
  };
}

type KrakenConnection =
  | { status: 'locked' | 'missing-keys'; credentials: null }
  | { status: 'managed' | 'configured'; credentials: KrakenCredentials; pending?: KrakenAccess };

async function krakenConnection(userId: string, access?: KrakenAccess | null): Promise<KrakenConnection> {
  const grant = access === undefined ? await getKrakenAccess(userId) : access;
  if (grant?.cipher) {
    const credentials = await readRememberedKraken(userId, grant);
    if (credentials) return { status: 'managed', credentials };
  }

  const state = await loadUserConfigState(userId);
  if (state.status === 'locked' || state.status === 'legacy') return { status: 'locked', credentials: null };
  const key = state.config.getUserSecret('KRAKEN_API_KEY');
  const secret = state.config.getUserSecret('KRAKEN_API_SECRET');
  if (!key || !secret) return { status: 'missing-keys', credentials: null };
  return { status: 'configured', credentials: { key, secret }, pending: grant ?? undefined };
}

async function checkKrakenConnection(userId: string, connection: KrakenConnection): Promise<AstraKrakenStatus> {
  if (!connection.credentials) return connection.status;
  let permissions: string[];
  try {
    permissions = await getKrakenKeyPermissions(connection.credentials);
  } catch {
    return 'broker-error';
  }
  if (!['query-funds', 'query-open-trades', 'query-closed-trades', 'modify-trades']
    .every((permission) => permissions.includes(permission))) return 'permissions';

  if (connection.pending) await saveRememberedKraken(userId, connection.pending, connection.credentials);
  return 'ready';
}

export async function checkAstraKraken(userId: string, verify: boolean): Promise<AstraKrakenStatus> {
  const connection = await krakenConnection(userId);
  return verify ? checkKrakenConnection(userId, connection) : connection.status;
}

/** After the user saves a different Kraken key, replace the copy Astra trades with. */
export async function syncAstraKraken(userId: string): Promise<void> {
  const access = await getKrakenAccess(userId);
  if (!access?.cipher) return;
  const saved = await krakenConnection(userId, { ...access, cipher: null });
  if (!saved.credentials) return;
  // An unreadable copy is as stale as a different one.
  const current = await readRememberedKraken(userId, access).catch(() => null);
  if (current?.key === saved.credentials.key && current.secret === saved.credentials.secret) return;
  // Astra needs trading permissions, not just a readable balance.
  if (await checkKrakenConnection(userId, { status: 'configured', credentials: saved.credentials }) !== 'ready') return;
  await forgetRememberedKraken(userId, access);
  await saveRememberedKraken(userId, access, saved.credentials);
}

export async function rememberAstraKrakenOnUnlock(userId: string): Promise<void> {
  const access = await getKrakenAccess(userId);
  if (access && !access.cipher) {
    await checkKrakenConnection(userId, await krakenConnection(userId, access));
  }
}

export async function astraExecutionBroker(userId: string, broker: AstraBroker, mode: AstraMode): Promise<AstraExecutionBroker | null> {
  if (broker === 'kraken' && mode === 'live') {
    const { credentials } = await krakenConnection(userId);
    return credentials ? krakenBroker(credentials) : null;
  }

  let state = await loadUserConfigState(userId);
  if (state.status !== 'unlocked') return null;
  if (broker === 'alpaca' && await refreshOauthTokens(userId, state.config)) state = await loadUserConfigState(userId);
  if (state.status !== 'unlocked') return null;
  const cfg = state.config;
  if (broker === 'alpaca' && mode === 'paper' && cfg.getUserPlain('ALPACA_PAPER') !== 'false' && cfg.getUserPlain('ALPACA_PAPER') !== '0') {
    const token = cfg.getUserSecret('ALPACA_OAUTH_TOKEN');
    const keyId = cfg.getUserSecret('ALPACA_API_KEY_ID');
    const secretKey = cfg.getUserSecret('ALPACA_API_SECRET_KEY');
    if (!token && (!keyId || !secretKey)) return null;
    return alpacaPaperBroker(new AlpacaClient({
      accessToken: token, keyId, secretKey, paper: true,
      fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }),
    }));
  }
  return null;
}
