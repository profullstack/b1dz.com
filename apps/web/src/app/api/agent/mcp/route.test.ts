import { beforeEach, describe, expect, it, vi } from 'vitest';

const authenticateAgentMock = vi.fn();
const placeAgentOrderMock = vi.fn();
const getAgentBudgetMock = vi.fn();
const getAgentPortfolioMock = vi.fn();
const getAgentQuoteMock = vi.fn();

vi.mock('@/lib/api-auth', () => ({
  authenticateAgent: (...a: unknown[]) => authenticateAgentMock(...a),
  // route imports the type only; provide a stub to satisfy the module
  unauthorized: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/agent-trade', () => ({
  placeAgentOrder: (...a: unknown[]) => placeAgentOrderMock(...a),
  getAgentBudget: (...a: unknown[]) => getAgentBudgetMock(...a),
  getAgentPortfolio: (...a: unknown[]) => getAgentPortfolioMock(...a),
  getAgentQuote: (...a: unknown[]) => getAgentQuoteMock(...a),
}));

const researchCatalogMock = vi.fn();
const researchSearchMock = vi.fn();
const runResearchCardMock = vi.fn();
vi.mock('@/lib/research-api', () => ({
  researchCatalog: (...a: unknown[]) => researchCatalogMock(...a),
  researchSearch: (...a: unknown[]) => researchSearchMock(...a),
  runResearchCard: (...a: unknown[]) => runResearchCardMock(...a),
  cardAsText: (run: { title: string }) => `${run.title} as text`,
}));

vi.mock('@b1dz/core', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getRuntimeSourceState: async () => null }));

async function importRoute() {
  return (await import('./route.js')) as typeof import('./route.js');
}

function rpc(method: string, params?: unknown, id: unknown = 1, withAuth = true) {
  return new Request('http://test.local/api/agent/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(withAuth ? { authorization: 'Bearer b1dz_agent_test' } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

describe('MCP route (e2e)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authenticateAgentMock.mockResolvedValue({ token: { scopes: ['read', 'trade:crypto'] }, scopes: ['read', 'trade:crypto'], tokenId: 't', userId: 'u', admin: {} });
  });

  it('answers initialize without a credential with 401 + WWW-Authenticate (starts OAuth)', async () => {
    const { POST } = await importRoute();
    const res = await POST(rpc('initialize', {}, 1, false) as never);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="https://b1dz.com/.well-known/oauth-protected-resource"');
    expect(authenticateAgentMock).not.toHaveBeenCalled();
  });

  it('handles initialize with an agent token and advertises tool capability', async () => {
    const { POST } = await importRoute();
    const res = await POST(rpc('initialize', { protocolVersion: '2025-06-18' }) as never);
    const body = await res.json();
    expect(body.result.serverInfo.name).toBe('b1dz-agent');
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it('rejects a bad JSON-RPC envelope with 400', async () => {
    const { POST } = await importRoute();
    const bad = new Request('http://test.local/api/agent/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer b1dz_agent_test' }, body: JSON.stringify({ foo: 'bar' }),
    });
    const res = await POST(bad as never);
    expect(res.status).toBe(400);
  });

  it('lists the trading and research tools (requires auth)', async () => {
    const { POST } = await importRoute();
    const res = await POST(rpc('tools/list') as never);
    const body = await res.json();
    const names = (body.result.tools as Array<{ name: string }>).map((t) => t.name).sort();
    expect(names).toEqual(['advisor_ask', 'advisor_commands', 'broker_account', 'cancel_stock_order', 'get_budget', 'get_portfolio', 'get_quote', 'place_order', 'place_stock_order', 'pnl_summary', 'recent_alerts', 'recent_trades', 'research_analyst', 'research_card', 'research_catalog', 'research_search', 'trading_status', 'venue_balances', 'watchlist_edit', 'watchlist_get']);
    for (const t of body.result.tools.filter((x: { name: string }) => x.name.startsWith('research_'))) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(body.result).toMatchObject({ resultType: 'complete', cacheScope: 'public' });
    expect(typeof body.result.ttlMs).toBe('number');
    const order = body.result.tools.find((t: { name: string }) => t.name === 'place_order');
    expect(order.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const t of body.result.tools) expect(t.title).toBeTruthy();
  });

  it('marks the account overview tools read-only and answers trading_status from the daemon state', async () => {
    const { POST } = await importRoute();
    const list = await (await POST(rpc('tools/list') as never)).json();
    for (const n of ['pnl_summary', 'trading_status', 'venue_balances', 'recent_trades', 'recent_alerts']) {
      const t = list.result.tools.find((x: { name: string }) => x.name === n);
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    const rows = [{ source_id: 'crypto-trade', payload: { enabled: true, daemon: { status: 'locked', lockReason: 'locked: unlock to resume', lastTickAt: new Date().toISOString() } }, updated_at: null }];
    const chain = (data: unknown) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.then = (r: (v: unknown) => void) => r({ data, error: null });
      return q;
    };
    authenticateAgentMock.mockResolvedValueOnce({ token: { scopes: ['read'] }, scopes: ['read'], tokenId: 't', userId: 'u', admin: { from: (t: string) => chain(t === 'source_state' ? rows : []) } });
    const res = await POST(rpc('tools/call', { name: 'trading_status', arguments: {} }) as never);
    const body = await res.json();
    expect(body.result.isError).toBe(false);
    const out = JSON.parse(body.result.content[0].text);
    expect(out.locked).toBe(true);
    expect(out.unlockUrl).toBe('https://b1dz.com/settings');
    expect(out.workers.find((w: { id: string }) => w.id === 'crypto-trade').status).toBe('locked');
  });

  it('401s tool calls without a valid agent token', async () => {
    authenticateAgentMock.mockResolvedValueOnce(null);
    const { POST } = await importRoute();
    const res = await POST(rpc('tools/list', undefined, 1) as never);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe(-32001);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('routes tools/call place_order through placeAgentOrder', async () => {
    placeAgentOrderMock.mockResolvedValue({ status: 202, body: { status: 'accepted', idempotencyKey: 'k' } });
    const { POST } = await importRoute();
    const res = await POST(rpc('tools/call', { name: 'place_order', arguments: { pair: 'BTC-USD', usd: 25 } }) as never);
    const body = await res.json();
    expect(placeAgentOrderMock).toHaveBeenCalledOnce();
    expect(placeAgentOrderMock.mock.calls[0]![1]).toMatchObject({ pair: 'BTC-USD', usd: 25 });
    // tool result is wrapped as MCP text content
    const text = JSON.parse(body.result.content[0].text);
    expect(text.status).toBe('accepted');
    expect(body.result.isError).toBe(false);
  });

  it('research_catalog returns compact dashboards and cards, narrowed by query', async () => {
    researchCatalogMock.mockReturnValue({
      dashboards: [{ id: 'rates', title: 'Rates & Curves', group: 'Rates & Credit', tabs: [{ id: 'us', title: 'U.S.', cards: ['rates.us-curve'] }] }],
      cards: [{ id: 'rates.us-curve', title: 'U.S. Treasury curve', source: 'U.S. Treasury', params: [{ name: 'range', label: 'Range', default: '1Y' }, { name: 'query', label: 'Query' }] }],
    });
    const { POST } = await importRoute();
    const res = await POST(rpc('tools/call', { name: 'research_catalog', arguments: { query: 'curve' } }) as never);
    const out = JSON.parse((await res.json()).result.content[0].text);
    expect(researchCatalogMock).toHaveBeenCalledWith('curve');
    expect(out.cards[0]).toEqual({ id: 'rates.us-curve', title: 'U.S. Treasury curve', source: 'U.S. Treasury', params: ['range=1Y', 'query'] });
    expect(out.dashboards[0].tabs[0]).toEqual({ title: 'U.S.', cards: ['rates.us-curve'] });
  });

  it('research_card returns rendered text by default and raw blocks for format json', async () => {
    const run = { id: 'rates.curve', title: 'U.S. Treasury curve', source: 'U.S. Treasury', params: {}, blocks: [] };
    runResearchCardMock.mockResolvedValue({ status: 200, body: run });
    const { POST } = await importRoute();
    const text = await (await POST(rpc('tools/call', { name: 'research_card', arguments: { id: 'rates.curve', params: { country: 'US' } } }) as never)).json();
    expect(runResearchCardMock).toHaveBeenCalledWith('rates.curve', { country: 'US' });
    expect(text.result.content[0].text).toBe('U.S. Treasury curve as text');
    expect(text.result.isError).toBe(false);
    const json = await (await POST(rpc('tools/call', { name: 'research_card', arguments: { id: 'rates.curve', format: 'json' } }) as never)).json();
    expect(JSON.parse(json.result.content[0].text)).toMatchObject({ id: 'rates.curve', source: 'U.S. Treasury' });
  });

  it('research_card for a metered card asks for payment (HTTP 402) without credit; a quote card stays free', async () => {
    const { setPayStoreForTest } = await import('@/lib/research-billing');
    setPayStoreForTest({
      insertCharge: async () => 1, chargeByNonce: async () => null, claimRetry: async () => false,
      markDelivered: async () => undefined, markUndelivered: async () => undefined,
      spendCents: async () => false, refundCents: async () => undefined, balanceCents: async () => 0,
    });
    runResearchCardMock.mockReset();
    runResearchCardMock.mockResolvedValue({ status: 200, body: { id: 'overview.chart', title: 'Price chart', source: 'Nasdaq', params: {}, blocks: [] } });
    const { POST } = await importRoute();
    const paid = await POST(rpc('tools/call', { name: 'research_card', arguments: { id: 'equities.risk-stats' } }) as never);
    expect(paid.status).toBe(402);
    const body = await paid.json();
    expect(body.error.code).toBe(402);
    expect(body.error.data.price_usd).toBe(0.03);
    expect(runResearchCardMock).not.toHaveBeenCalled();
    const free = await POST(rpc('tools/call', { name: 'research_card', arguments: { id: 'overview.chart' } }) as never);
    expect(free.status).toBe(200);
    expect(runResearchCardMock).toHaveBeenCalledWith('overview.chart', {});
    setPayStoreForTest(undefined);
  });

  it('research_card reports a failed source as a tool error, and research_search returns hits', async () => {
    runResearchCardMock.mockResolvedValue({ status: 502, body: { error: 'Nasdaq: HTTP 503' } });
    researchSearchMock.mockResolvedValue([{ kind: 'security', label: 'AAPL', dashboard: 'company', params: { symbol: 'AAPL' } }]);
    const { POST } = await importRoute();
    const failed = await (await POST(rpc('tools/call', { name: 'research_card', arguments: { id: 'overview.chart' } }) as never)).json();
    expect(failed.result.isError).toBe(true);
    expect(JSON.parse(failed.result.content[0].text).error).toBe('Nasdaq: HTTP 503');
    const found = await (await POST(rpc('tools/call', { name: 'research_search', arguments: { query: 'apple' } }) as never)).json();
    expect(JSON.parse(found.result.content[0].text).hits[0].params).toEqual({ symbol: 'AAPL' });
  });

  it('returns an isError tool result for an unknown tool', async () => {
    const { POST } = await importRoute();
    const res = await POST(rpc('tools/call', { name: 'launch_missiles', arguments: {} }) as never);
    const body = await res.json();
    expect(body.result.isError).toBe(true);
    expect(JSON.parse(body.result.content[0].text).error).toMatch(/unknown tool/);
  });

  it('returns -32601 for an unknown method', async () => {
    const { POST } = await importRoute();
    const res = await POST(rpc('resources/list') as never);
    const body = await res.json();
    expect(body.error.code).toBe(-32601);
  });
});
