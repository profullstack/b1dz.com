import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { astraExecutionBroker, checkAstraKraken } from './astra-brokers.js';

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  permissions: vi.fn(),
  balances: vi.fn(),
  placeOrder: vi.fn(),
}));

vi.mock('./user-config.js', () => ({ loadUserConfigState: mocks.loadConfig }));
vi.mock('@b1dz/source-crypto-arb', () => ({
  getKrakenKeyPermissions: mocks.permissions,
  getKrakenAvailableBalances: mocks.balances,
  placeOrder: mocks.placeOrder,
}));

describe('Astra Kraken connection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('ASTRA_MANAGED_KRAKEN_USER_ID', 'designated-account');
    vi.stubEnv('ASTRA_MANAGED_KRAKEN_API_KEY', 'fixture-client-id');
    vi.stubEnv('ASTRA_MANAGED_KRAKEN_API_SECRET', 'fixture-client-secret');
    mocks.loadConfig.mockResolvedValue({ status: 'locked' });
    mocks.permissions.mockResolvedValue(['query-funds', 'modify-trades', 'query-open-trades', 'query-closed-trades']);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('checks and reads a designated account without a vault unlock', async () => {
    expect(await checkAstraKraken('designated-account', false)).toBe('managed');
    expect(await checkAstraKraken('designated-account', true)).toBe('ready');
    const broker = await astraExecutionBroker('designated-account', 'kraken', 'live');
    mocks.balances.mockResolvedValue({ ZUSD: { balance: '100', hold_trade: '0' } });
    expect(await broker?.account()).toMatchObject({ cash: 100 });
    expect(mocks.loadConfig).not.toHaveBeenCalled();
    expect(mocks.placeOrder).not.toHaveBeenCalled();
  });

  it('keeps the managed key exclusive to the designated Astra account', async () => {
    expect(await checkAstraKraken('another-account', true)).toBe('locked');
    expect(await astraExecutionBroker('another-account', 'kraken', 'live')).toBeNull();
    expect(await astraExecutionBroker('designated-account', 'alpaca', 'paper')).toBeNull();
    expect(mocks.permissions).not.toHaveBeenCalled();
  });

  it('requires Kraken to accept the key and confirm order permissions', async () => {
    mocks.permissions.mockRejectedValueOnce(new Error('authorization rejected'));
    expect(await checkAstraKraken('designated-account', true)).toBe('broker-error');
    mocks.permissions.mockResolvedValueOnce(['query-funds']);
    expect(await checkAstraKraken('designated-account', true)).toBe('permissions');
  });
});
