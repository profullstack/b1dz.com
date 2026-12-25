import { beforeEach, describe, expect, it, vi } from 'vitest';
import { astraExecutionBroker, checkAstraKraken, rememberAstraKrakenOnUnlock, syncAstraKraken } from './astra-brokers.js';

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  access: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  forget: vi.fn(),
  permissions: vi.fn(),
  balances: vi.fn(),
  placeOrder: vi.fn(),
}));

vi.mock('./astra-kraken-access.js', () => ({
  getKrakenAccess: mocks.access, readRememberedKraken: mocks.read, saveRememberedKraken: mocks.save,
  forgetRememberedKraken: mocks.forget,
}));
vi.mock('./user-config.js', () => ({ loadUserConfigState: mocks.loadConfig }));
vi.mock('@b1dz/source-crypto-arb', () => ({
  getKrakenKeyPermissions: mocks.permissions,
  getKrakenAvailableBalances: mocks.balances,
  placeOrder: mocks.placeOrder,
}));

const keys = { key: 'test-key', secret: 'test-secret' };
const pending = { request_id: 'next-unlock', cipher: null };
const saved = { ...pending, cipher: { ciphertext: 'sealed' } };

describe('Astra Kraken connection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockImplementation(async (userId: string) => userId === 'linked-user' ? saved : null);
    mocks.read.mockResolvedValue(keys);
    mocks.loadConfig.mockResolvedValue({ status: 'locked' });
    mocks.permissions.mockResolvedValue(['query-funds', 'modify-trades', 'query-open-trades', 'query-closed-trades']);
  });

  it('checks and reads a saved connection without a vault unlock', async () => {
    expect(await checkAstraKraken('linked-user', false)).toBe('managed');
    expect(await checkAstraKraken('linked-user', true)).toBe('ready');
    const broker = await astraExecutionBroker('linked-user', 'kraken', 'live');
    mocks.balances.mockResolvedValue({ ZUSD: { balance: '100', hold_trade: '0' } });
    expect(await broker?.account()).toMatchObject({ cash: 100 });
    expect(mocks.loadConfig).not.toHaveBeenCalled();
    expect(mocks.placeOrder).not.toHaveBeenCalled();
  });

  it('keeps the managed key exclusive to the Astra account that saved it', async () => {
    expect(await checkAstraKraken('another-account', true)).toBe('locked');
    expect(await astraExecutionBroker('another-account', 'kraken', 'live')).toBeNull();
    expect(await astraExecutionBroker('linked-user', 'alpaca', 'paper')).toBeNull();
    expect(mocks.permissions).not.toHaveBeenCalled();
  });

  it('saves only the verified Kraken credential from an unlocked account with a pending request', async () => {
    mocks.access.mockResolvedValue(pending);
    await rememberAstraKrakenOnUnlock('linked-user');
    expect(mocks.save).not.toHaveBeenCalled();

    const getUserSecret = (key: string) => ({ KRAKEN_API_KEY: keys.key, KRAKEN_API_SECRET: keys.secret })[key];
    mocks.loadConfig.mockResolvedValue({ status: 'unlocked', config: { getUserSecret } });
    mocks.permissions.mockResolvedValueOnce(['query-funds']);
    await rememberAstraKrakenOnUnlock('linked-user');
    expect(mocks.save).not.toHaveBeenCalled();

    await rememberAstraKrakenOnUnlock('linked-user');
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('linked-user', pending, keys);
    expect(mocks.placeOrder).not.toHaveBeenCalled();
  });

  it('replaces its copy when a different working key is saved, and only then', async () => {
    const vault = (key: string) => mocks.loadConfig.mockResolvedValue({
      status: 'unlocked',
      config: { getUserSecret: (name: string) => ({ KRAKEN_API_KEY: key, KRAKEN_API_SECRET: keys.secret })[name] },
    });
    vault(keys.key);
    await syncAstraKraken('linked-user');
    vault('new-key');
    mocks.permissions.mockResolvedValueOnce(['query-funds']);
    await syncAstraKraken('linked-user');
    await syncAstraKraken('another-account');
    expect(mocks.forget).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();

    await syncAstraKraken('linked-user');
    expect(mocks.forget).toHaveBeenCalledExactlyOnceWith('linked-user', saved);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('linked-user', saved, { key: 'new-key', secret: keys.secret });
  });

  it('requires Kraken to accept the key and confirm order permissions', async () => {
    mocks.permissions.mockRejectedValueOnce(new Error('authorization rejected'));
    expect(await checkAstraKraken('linked-user', true)).toBe('broker-error');
    mocks.permissions.mockResolvedValueOnce(['query-funds']);
    expect(await checkAstraKraken('linked-user', true)).toBe('permissions');
  });
});
