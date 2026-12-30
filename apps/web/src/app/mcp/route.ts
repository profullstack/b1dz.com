import type { NextRequest } from 'next/server';
import { authenticateAgent, type AuthedAgent } from '@/lib/api-auth';
import { ACCESS_PREFIX, CORS_HEADERS, mcpPathOf, resolveAccessToken, resourceMetadataUrl, SCOPE } from '@/lib/mcp-oauth';
import { createAdminSupabase } from '@/lib/supabase';
import { getAgentBudget, getAgentPortfolio, getAgentQuote, placeAgentOrder } from '@/lib/agent-trade';
import { cardAsText, researchCatalog, researchSearch } from '@/lib/research-api';
import { askAnalystFor, runCardFor, type Outcome } from '@/lib/research-billing';
import { monetizationConfig } from '@/lib/monetization';
import { changeWatchlist, readWatchlist } from '@/lib/terminal-api';
import { cancelAgentStockOrder, getAgentBrokerAccount, placeAgentStockOrder, type AgentEquityResult } from '@/lib/agent-equity';
import { advisorCommands, advisorDeps, askAdvisor } from '@/lib/advisor';
import { alertsView, loadAgentQueue, loadAlerts, loadLiveStrategies, loadSources, pnlSummary, recentTrades, venueBalances, workerStatus } from '@/lib/agent-overlord';

export const dynamic = 'force-dynamic';

/**
 * MCP server (the Base-MCP analog) — exposes b1dz crypto trading to external AI
 * agents (Claude, ChatGPT, any MCP client) as tools, over MCP's JSON-RPC HTTP
 * transport. Auth: a scoped agent token (Authorization: Bearer b1dz_agent_…) or
 * an OAuth 2.1 access token (b1dz_oat_…, see lib/mcp-oauth.ts) whose grant is
 * backed by its own agent token. Either way every tool funnels through the
 * shared policy in agent-trade.ts, so trades stay hard-capped by that
 * sub-account's budget.
 *
 * Any request without a valid credential is HTTP 401 with
 * `WWW-Authenticate: Bearer resource_metadata=…` (MCP authorization spec), so
 * connector UIs (claude.ai, ChatGPT) start OAuth on the first request.
 */

/** Newest first; an initialize asking for one of these gets it back, anything else gets the newest. */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Research tools read public market data from outside b1dz. */
const READ_WORLD = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const TOOLS = [
  {
    name: 'get_budget',
    title: 'Get agent budget',
    description: "Get this agent token's spend budget, amount spent this window, and remaining USD.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Get agent budget', ...READ },
  },
  {
    name: 'get_portfolio',
    title: 'Get portfolio',
    description: 'Get the current crypto positions and daily P/L for the linked account.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Get portfolio', ...READ },
  },
  {
    name: 'get_quote',
    title: 'Get quote',
    description: 'Get the latest known price for a trading pair (e.g. BTC-USD).',
    inputSchema: {
      type: 'object',
      properties: { pair: { type: 'string', description: 'Trading pair, e.g. BTC-USD' } },
      required: ['pair'],
    },
    annotations: { title: 'Get quote', ...READ },
  },
  {
    name: 'place_order',
    title: 'Place crypto buy',
    description: 'Place a crypto BUY for the given USD amount, hard-capped by the token budget. Returns accepted/queued; the engine re-checks risk + budget before execution.',
    inputSchema: {
      type: 'object',
      properties: {
        pair: { type: 'string', description: 'Trading pair, e.g. BTC-USD' },
        usd: { type: 'number', description: 'USD notional to buy' },
        exchange: { type: 'string', description: 'Optional exchange hint (kraken|coinbase|binance-us|gemini)' },
        idempotencyKey: { type: 'string', description: 'Optional client key to dedupe retries' },
      },
      required: ['pair', 'usd'],
    },
    // Spends real money on an exchange: not read-only, not undoable, reaches outside b1dz.
    annotations: { title: 'Place crypto buy', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'research_catalog',
    title: 'List research cards',
    description:
      'List the market research cards (equities, options, rates, credit, FX, futures, energy, shipping, macro, SEC filings, news) with their ids, sources and params. Pass query to narrow by id or title, e.g. "yield curve", "options", "company".',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Optional filter on card id, title or description' } },
      additionalProperties: false,
    },
    annotations: { title: 'List research cards', ...READ },
  },
  {
    name: 'research_search',
    title: 'Search research',
    description:
      'Find a security or dataset: ticker, company name, SEC CIK, or a dataset word (cpi, sofr, payrolls). Each hit names the dashboard to use and the params (e.g. symbol) to pass to that dashboard\'s cards.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Ticker, company name, CIK, dataset or dashboard name' } },
      required: ['query'],
    },
    annotations: { title: 'Search research', ...READ_WORLD },
  },
  {
    name: 'research_card',
    title: 'Run a research card',
    description:
      'Run one research card and get its data with the source and data date. Ids come from research_catalog. params are the card\'s inputs, e.g. {"symbol":"NVDA","range":"1Y"} or {"country":"DE"}; omitted params take the card default. format "text" (default) returns aligned tables; "json" returns the raw blocks. Quotes can be delayed; research only, not investment advice. Cards marked metered in research_catalog (derived analytics, FRED, EIA) cost $0.03 USDC per call, drawn from the account\'s prepaid agent credit or paid by x402 (HTTP 402 with an offer otherwise); quote cards are always free.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Card id, e.g. rates.us-curve' },
        params: { type: 'object', description: 'Card inputs by name', additionalProperties: { type: 'string' } },
        format: { type: 'string', enum: ['text', 'json'], description: 'text (default) or json' },
      },
      required: ['id'],
    },
    annotations: { title: 'Run a research card', ...READ_WORLD },
  },
  {
    name: 'research_analyst',
    title: 'Ask the AI analyst',
    description:
      'Ask the b1dz AI analyst (open models on the c0mpute network) a market question. It answers from research cards: pass cards [{id, params}] (at most 4) or let it pick them. Returns the answer and the cards and sources it used. Costs $0.35 USDC per query, drawn from the account\'s prepaid agent credit or paid by x402 (HTTP 402 with an offer otherwise). Research only, not investment advice.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, e.g. "Is the 2s10s curve still inverted and what does credit say?"' },
        cards: {
          type: 'array',
          description: 'Optional cards to answer from',
          items: { type: 'object', properties: { id: { type: 'string' }, params: { type: 'object', additionalProperties: { type: 'string' } } }, required: ['id'] },
        },
      },
      required: ['question'],
    },
    annotations: { title: 'Ask the AI analyst', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'advisor_commands',
    title: 'Finance advisor commands',
    description: 'List the Agentic Advisor: Finance commands (/analyze, /cashflow, /runway, /pnl, /spend, /forecast) with what each does. Free to call.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { title: 'Finance advisor commands', ...READ },
  },
  {
    name: 'advisor_ask',
    title: 'Ask the finance advisor',
    description:
      'Run one Agentic Advisor: Finance command, e.g. "/runway cash 120000, burn 15000 a month" or "/pnl last quarter". A line with no slash command is /analyze. Pass figures or CSV in data; includeAccount adds the user\'s b1dz trading P&L, balances and recent trades. Needs the paid Agentic Advisor: Finance plugin on the account (b1dz.com/store); it fails with a message saying so otherwise. Analysis, not financial, tax or legal advice.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line, e.g. "/cashflow last 6 months"' },
        data: { type: 'string', description: 'Optional figures or CSV to work from' },
        includeAccount: { type: 'boolean', description: 'Include the b1dz account snapshot (default false)' },
      },
      required: ['command'],
    },
    annotations: { title: 'Ask the finance advisor', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'watchlist_get',
    title: 'Read the watchlist',
    description:
      'The tickers on this user\'s research terminal watchlist (the list b1dz.com/terminal shows). To price them, pass the symbols to research_card with id "overview.watchlist" and params {"symbols":"AAPL,MSFT"}.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Read the watchlist', ...READ },
  },
  {
    name: 'watchlist_edit',
    title: 'Edit the watchlist',
    description:
      'Add or remove tickers on this user\'s research terminal watchlist. A watchlist is only a list to look at: nothing here buys or sells, and the automated strategies never trade it. Returns the new list.',
    inputSchema: {
      type: 'object',
      properties: {
        add: { type: 'array', items: { type: 'string' }, description: 'Tickers to add, e.g. ["NVDA","BTC-USD"]' },
        remove: { type: 'array', items: { type: 'string' }, description: 'Tickers to remove' },
      },
      additionalProperties: false,
    },
    // Changes a saved list the user can change back; touches nothing outside b1dz.
    annotations: { title: 'Edit the watchlist', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'broker_account',
    title: 'Read the broker account',
    description:
      'The user\'s linked stock broker (Alpaca, moomoo, ...): which brokers are linked, paper or live, buying power, positions, and open and recent orders. Read-only. Fails with "locked" until the user unlocks trading with their passphrase.',
    inputSchema: {
      type: 'object',
      properties: { broker: { type: 'string', description: 'Linked broker id, e.g. alpaca or moomoo. Default: the user\'s chosen broker' } },
      additionalProperties: false,
    },
    annotations: { title: 'Read the broker account', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'place_stock_order',
    title: 'Place a stock order',
    description:
      'Buy or sell a U.S. stock or ETF through the user\'s own broker. Needs the trade:equity scope and, for a buy, budget: the cost is charged to this connection\'s budget. A buy must have a known maximum cost: notionalUsd (a market order for that many dollars), or a limit order with qty and limitPrice. A market buy by share count is refused. A sell can never exceed the shares held. Check broker_account first: "paper": false means real money. Confirm the symbol, side and size with the user before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Ticker, e.g. AAPL' },
        side: { type: 'string', enum: ['buy', 'sell'] },
        qty: { type: 'number', description: 'Shares. Use this or notionalUsd, not both' },
        notionalUsd: { type: 'number', description: 'Dollar amount for a market order (brokers with fractional shares; others round down to whole shares)' },
        type: { type: 'string', enum: ['market', 'limit'], description: 'Default market' },
        limitPrice: { type: 'number', description: 'Required for a limit order' },
        tif: { type: 'string', enum: ['day', 'gtc'], description: 'Default day' },
        extendedHours: { type: 'boolean', description: 'Limit orders only' },
        broker: { type: 'string', description: 'Linked broker id. Default: the user\'s chosen broker' },
      },
      required: ['symbol', 'side'],
    },
    // Spends real money at a broker when the account is live: not read-only, not undoable.
    annotations: { title: 'Place a stock order', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'cancel_stock_order',
    title: 'Cancel a stock order',
    description: 'Cancel an open order at the user\'s broker by its orderId (from broker_account). Needs the trade:equity scope.',
    inputSchema: {
      type: 'object',
      properties: { orderId: { type: 'string' }, broker: { type: 'string', description: 'Linked broker id. Default: the user\'s chosen broker' } },
      required: ['orderId'],
    },
    annotations: { title: 'Cancel a stock order', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'pnl_summary',
    title: 'Earnings and losses',
    description:
      'Profit and loss of the account\'s crypto engine: realized (closed trades, after fees) for today, 7 days, 30 days and all time with wins/losses, unrealized P&L of open positions, the engine\'s own day figure and loss-limit flag, and a daily series for a chart. tzOffsetMinutes (as JavaScript Date#getTimezoneOffset) sets where "today" starts; default UTC.',
    inputSchema: {
      type: 'object',
      properties: {
        tzOffsetMinutes: { type: 'number', description: 'Minutes behind UTC, e.g. 480 for PST. Default 0' },
        days: { type: 'number', description: 'Days in the daily series, 1-365. Default 30' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Earnings and losses', ...READ },
  },
  {
    name: 'trading_status',
    title: 'Trading workers',
    description:
      'Each trading worker (crypto trader, arbitrage, DCA, stocks, pump.fun, arb pipeline) with its state: running, locked, error, disabled, idle, stale or off, last tick and version; whether trading is locked (after every deploy, until the user clicks "Unlock trading" at b1dz.com/settings), per-exchange readiness and blocks, and the user\'s own strategies switched on to run live. Read-only: this cannot unlock, start or stop anything.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Trading workers', ...READ },
  },
  {
    name: 'venue_balances',
    title: 'Balances per venue',
    description: 'Balances on each linked exchange (Kraken, Binance.US, Coinbase, Gemini) and DEX wallet, valued in USD at the latest prices the daemon has, with each venue\'s last error (e.g. an invalid API key).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Balances per venue', ...READ },
  },
  {
    name: 'recent_trades',
    title: 'Recent trades',
    description: 'The newest closed crypto trades (entry, exit, net P&L, fee), recent stock orders from the equities worker, and agent buys still queued for the engine.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '1-200, default 25' } },
      additionalProperties: false,
    },
    annotations: { title: 'Recent trades', ...READ },
  },
  {
    name: 'recent_alerts',
    title: 'Recent alerts',
    description: 'The newest alerts the trading daemon raised for this account (level good, warn, bad or info) and the crypto engine\'s recent activity log.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '1-100, default 20' } },
      additionalProperties: false,
    },
    annotations: { title: 'Recent alerts', ...READ },
  },
] as const;

function rpcResult(id: unknown, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: CORS_HEADERS });
}
function rpcError(id: unknown, code: number, message: string, httpStatus = 200) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status: httpStatus, headers: CORS_HEADERS });
}

/** 401 + the RFC 9728 pointer; `invalid_token` when a credential was sent but did not resolve. */
function challenge(req: Request, id: unknown, presented: boolean) {
  const parts = [`Bearer resource_metadata="${resourceMetadataUrl(undefined, mcpPathOf(req))}"`, `scope="${SCOPE}"`];
  if (presented) parts.push('error="invalid_token"', 'error_description="The access token is invalid or expired"');
  return Response.json(
    { jsonrpc: '2.0', id, error: { code: -32001, message: 'unauthorized: sign in with OAuth or provide a valid b1dz_agent_ token' } },
    { status: 401, headers: { ...CORS_HEADERS, 'www-authenticate': parts.join(', '), 'cache-control': 'no-store' } },
  );
}

function bearer(req: NextRequest): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec((req.headers.get('authorization') ?? '').trim());
  return m ? m[1] : null;
}

/** OAuth access token or b1dz_agent_ key; both resolve to the same AuthedAgent shape. */
async function principal(req: NextRequest, token: string): Promise<AuthedAgent | null> {
  if (token.startsWith(ACCESS_PREFIX)) return resolveAccessToken(createAdminSupabase(), token);
  return authenticateAgent(req);
}
function toolText(payload: unknown, isError = false) {
  // A string is already the answer (a rendered research card); everything else is JSON.
  return { content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }], isError };
}

/** A refused broker call is a tool error with the refusal as its text. */
function equity(r: AgentEquityResult): Record<string, unknown> {
  if (r.status >= 400) throw new Error(String(r.body.error ?? `request failed (${r.status})`));
  return r.body;
}

/** A paid tool that was not paid: the HTTP layer answers 402 with the x402 offer. */
class PaymentNeeded extends Error {
  constructor(public outcome: Outcome<unknown>) {
    super(String((outcome.body as { error?: unknown }).error ?? 'payment required'));
  }
}

async function runTool(agent: AuthedAgent, name: string, args: Record<string, unknown>, req: NextRequest) {
  switch (name) {
    case 'get_budget': return (await getAgentBudget(agent)).body;
    case 'get_portfolio': return (await getAgentPortfolio(agent)).body;
    case 'get_quote': return (await getAgentQuote(agent, String(args.pair ?? ''))).body;
    case 'place_order':
      return (await placeAgentOrder(agent, {
        pair: String(args.pair ?? ''),
        usd: Number(args.usd),
        exchange: typeof args.exchange === 'string' ? args.exchange : undefined,
        idempotencyKey: typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined,
      })).body;
    case 'research_catalog': {
      const { dashboards, cards } = researchCatalog(typeof args.query === 'string' ? args.query : undefined);
      return {
        dashboards: dashboards.map((d) => ({ id: d.id, title: d.title, group: d.group, tabs: d.tabs.map((t) => ({ title: t.title, cards: t.cards })) })),
        cards: cards.map((c) => ({ id: c.id, title: c.title, source: c.source, needsKey: c.needsKey, ...(c.metered ? { metered: true, priceUsd: monetizationConfig().cardPriceUsd } : {}), params: c.params.map((p) => `${p.name}${p.default ? `=${p.default}` : ''}`) })),
        pricing: 'metered cards cost USDC per call (prepaid agent credit or x402); all others are free. https://b1dz.com/pricing',
      };
    }
    case 'research_search':
      return { hits: await researchSearch(String(args.query ?? '')) };
    case 'research_card': {
      const params = args.params && typeof args.params === 'object' ? (args.params as Record<string, unknown>) : {};
      const out = await runCardFor({ kind: 'agent', userId: agent.userId, agentTokenId: agent.tokenId }, req, String(args.id ?? ''), params);
      if (out.status === 402) throw new PaymentNeeded(out);
      const body = out.body as Parameters<typeof cardAsText>[0] | { error: string };
      if ('error' in body) throw new Error(String(body.error));
      return args.format === 'json' ? body : cardAsText(body);
    }
    case 'research_analyst': {
      const out = await askAnalystFor({ kind: 'agent', userId: agent.userId, agentTokenId: agent.tokenId }, req, { question: args.question, cards: args.cards });
      if (out.status === 402) throw new PaymentNeeded(out);
      const body = out.body as { error?: string; answer?: string; sources?: { id: string; title: string; source: string; asOf?: string }[] };
      if (out.status !== 200 || body.error) throw new Error(String(body.error ?? `analyst failed (${out.status})`));
      const srcs = (body.sources ?? []).map((s) => `- ${s.title} (${s.id}), ${s.source}${s.asOf ? `, as of ${s.asOf}` : ''}`).join('\n');
      return `${body.answer}\n\nCards used:\n${srcs || '- none'}`;
    }
    case 'advisor_commands':
      return { commands: advisorCommands(), plugin: 'agentic-advisor-finance', store: 'https://b1dz.com/store#advisors' };
    case 'advisor_ask': {
      const out = await askAdvisor(agent.userId, { command: args.command, data: args.data, includeAccount: args.includeAccount === true }, advisorDeps(agent.admin));
      const body = out.body as { error?: string; answer?: string };
      if (out.status === 402) throw new Error(`${body.error} https://b1dz.com/store#advisors`);
      if (out.status !== 200 || !body.answer) throw new Error(String(body.error ?? `advisor failed (${out.status})`));
      return body.answer;
    }
    case 'broker_account':
      return equity(await getAgentBrokerAccount(agent, args.broker));
    case 'place_stock_order':
      return equity(await placeAgentStockOrder(agent, args));
    case 'cancel_stock_order':
      return equity(await cancelAgentStockOrder(agent, args));
    case 'watchlist_get':
      return readWatchlist(agent.admin, agent.userId);
    case 'watchlist_edit':
      return changeWatchlist(agent.admin, agent.userId, args.add, args.remove);
    case 'pnl_summary': {
      const sources = await loadSources(agent);
      return pnlSummary(sources['crypto-trade']?.payload ?? null, Date.now(), Number(args.tzOffsetMinutes) || 0, Number(args.days) || 30);
    }
    case 'trading_status': {
      const [sources, strategies] = await Promise.all([loadSources(agent), loadLiveStrategies(agent)]);
      return { ...workerStatus(sources, Date.now()), liveStrategies: strategies };
    }
    case 'venue_balances': {
      const sources = await loadSources(agent);
      return venueBalances(sources['crypto-arb']?.payload ?? null, sources['crypto-trade']?.payload ?? null, Date.now());
    }
    case 'recent_trades': {
      const [sources, queue] = await Promise.all([loadSources(agent), loadAgentQueue(agent)]);
      return recentTrades(sources, queue, Number(args.limit) || 25);
    }
    case 'recent_alerts': {
      const limit = Number(args.limit) || 20;
      const [sources, rows] = await Promise.all([loadSources(agent), loadAlerts(agent, limit)]);
      return alertsView(rows, sources['crypto-trade']?.payload ?? null, limit);
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

export async function POST(req: NextRequest) {
  const token = bearer(req);
  const agent = token ? await principal(req, token) : null;
  const msg = (await req.json().catch(() => null)) as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> } | null;
  if (!agent) return challenge(req, msg?.id ?? null, Boolean(token));
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id ?? null, -32600, 'invalid JSON-RPC request', 400);
  }

  if (msg.method === 'initialize') {
    const asked = String(msg.params?.protocolVersion ?? '');
    return rpcResult(msg.id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'b1dz-agent', title: 'b1dz', version: '1.6.0' },
      instructions:
        'b1dz crypto trading and market research for agents. get_budget, get_portfolio and get_quote are read-only. Account overview (read-only): pnl_summary (earnings and losses by period, realized and unrealized), trading_status (workers and whether trading is locked), venue_balances, recent_trades, recent_alerts. place_order queues a crypto BUY, hard-capped by this connection\'s budget; it fails when the connection has no trading budget. Research (read-only, public sources): research_catalog lists the cards, research_search finds a ticker or dataset, research_card runs one card (quotes, financials, option chains, yield curves, macro, filings, news) and names its source; quote cards are free, metered cards (derived analytics, FRED, EIA) cost $0.03 USDC each. research_analyst asks the AI analyst ($0.35 per query). Paid calls draw on the account\'s prepaid agent credit (b1dz.com/pricing) or answer HTTP 402 with an x402 offer. Finance advisor (a paid store plugin on the account): advisor_commands lists its commands and advisor_ask runs one on the user\'s figures. watchlist_get and watchlist_edit read and change the user\'s research watchlist; a watchlist never trades. Stocks through the user\'s own broker: broker_account reads it; place_stock_order and cancel_stock_order need the trade:equity scope, charge buys to this connection\'s budget, and can be real money when the account is live, so confirm with the user first.',
    });
  }
  if (msg.method.startsWith('notifications/')) return new Response(null, { status: 202, headers: CORS_HEADERS });
  if (msg.method === 'ping') return rpcResult(msg.id, {});

  if (msg.method === 'tools/list') {
    // resultType/ttlMs/cacheScope: required on list results by current MCP clients.
    return rpcResult(msg.id, { tools: TOOLS, resultType: 'complete', ttlMs: 300_000, cacheScope: 'public' });
  }
  if (msg.method === 'tools/call') {
    const name = String(msg.params?.name ?? '');
    const args = (msg.params?.arguments as Record<string, unknown>) ?? {};
    try {
      const out = await runTool(agent, name, args, req);
      return rpcResult(msg.id, toolText(out));
    } catch (e) {
      if (e instanceof PaymentNeeded) {
        // HTTP 402 with the x402 offer, so an x402-aware client can pay and retry.
        return Response.json(
          { jsonrpc: '2.0', id: msg.id, error: { code: 402, message: e.message, data: e.outcome.body } },
          { status: 402, headers: { ...CORS_HEADERS, ...e.outcome.headers } },
        );
      }
      return rpcResult(msg.id, toolText({ error: (e as Error).message }, true));
    }
  }

  return rpcError(msg.id ?? null, -32601, `method not found: ${msg.method}`);
}

/** No server-to-client stream: 401 for anyone signed out (starts OAuth), 405 otherwise. */
export async function GET(req: NextRequest) {
  const token = bearer(req);
  const agent = token ? await principal(req, token) : null;
  if (!agent) return challenge(req, null, Boolean(token));
  return new Response(null, { status: 405, headers: { ...CORS_HEADERS, allow: 'POST, OPTIONS' } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
