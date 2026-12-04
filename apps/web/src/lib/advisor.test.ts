import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_CATALOG } from '@b1dz/core';
import {
  ADVISOR_PLUGIN_ID,
  BOARD_NOTE,
  NOT_SUBSCRIBED,
  advisorCommands,
  advisorCostUsd,
  askAdvisor,
  buildAdvisorPrompt,
  finishAdvisorAnswer,
  installIsPaid,
  marketContext,
  tickerCandidates,
  type MarketDeps,
  resolveAccess,
  stripCharts,
  type AdvisorConfig,
  type AdvisorDeps,
  type InstallRow,
} from './advisor';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const DAY = 86_400_000;
const cfg: AdvisorConfig = { dailyQueries: 3, paidMonthlyCapUsd: 5, maxDataChars: 1000, maxTokens: 3000 };
const paid: InstallRow = { status: 'active', paid_until: new Date(NOW + 10 * DAY).toISOString() };

interface Fake {
  deps: AdvisorDeps;
  calls: { system: string; user: string; only?: string[] }[];
  recorded: { userId: string; model: string; costUsd: number }[];
  snapshots: number;
}

function fake(over: { install?: InstallRow | null; todayQueries?: number; monthPaidCostUsd?: number; provider?: string; model?: string; text?: string; fail?: boolean } = {}): Fake {
  const f: Fake = { calls: [], recorded: [], snapshots: 0, deps: undefined as never };
  f.deps = {
    now: () => NOW,
    readInstall: async () => (over.install === undefined ? paid : over.install),
    readUsage: async () => ({ todayQueries: over.todayQueries ?? 0, monthPaidCostUsd: over.monthPaidCostUsd ?? 0 }),
    record: async (r) => void f.recorded.push(r),
    accountSnapshot: async () => {
      f.snapshots++;
      return '{"pnl":{"realized":{"d30":{"netUsd":412.5}}}}';
    },
    generate: async (req) => {
      f.calls.push(req);
      if (over.fail) throw new Error('all providers failed');
      return { text: over.text ?? '| scenario | runway |\n| base | 8.0 |', provider: over.provider ?? 'c0mpute', model: over.model ?? 'qwen3.8:9b', usage: { inputTokens: 2000, outputTokens: 500, estimated: true } };
    },
  };
  return f;
}

afterEach(() => vi.unstubAllEnvs());

describe('the catalog entry', () => {
  it('is a paid monthly subscription the store can check out', () => {
    const entry = PLUGIN_CATALOG.find((e) => e.manifest.id === ADVISOR_PLUGIN_ID);
    expect(entry?.status).toBe('ready');
    expect(entry?.pricing).toEqual({ model: 'subscription', usdPerMonth: 15 });
    expect(entry?.manifest.kind).toBe('module');
  });
});

describe('commands', () => {
  it('serves the six data commands from the package and leaves /board out', () => {
    expect(advisorCommands().map((c) => c.name)).toEqual(['analyze', 'cashflow', 'forecast', 'pnl', 'runway', 'spend']);
    expect(advisorCommands().find((c) => c.name === 'runway')?.usage).toBe('/runway [cash, burn or scenario]');
  });
});

describe('access', () => {
  it('needs an active install whose paid_until is in the future', () => {
    expect(installIsPaid(paid, NOW)).toBe(true);
    expect(installIsPaid({ status: 'active', paid_until: new Date(NOW - 1).toISOString() }, NOW)).toBe(false);
    expect(installIsPaid({ status: 'cancelled', paid_until: paid.paid_until }, NOW)).toBe(false);
    // A subscription row with no end date was never paid for.
    expect(installIsPaid({ status: 'active', paid_until: null }, NOW)).toBe(false);
    expect(installIsPaid(null, NOW)).toBe(false);
  });

  it('lets a b1dz admin in without an install, and nobody else', () => {
    vi.stubEnv('B1DZ_ADMIN_USER_IDS', 'admin-1');
    expect(resolveAccess(null, 'admin-1', NOW)).toEqual({ ok: true, paidUntil: null, admin: true });
    expect(resolveAccess(null, 'u1', NOW).ok).toBe(false);
  });
});

describe('buildAdvisorPrompt', () => {
  it('expands a command with the package prompt and the b1dz context', () => {
    const r = buildAdvisorPrompt({ line: '/runway cash 120000, burn 15000 a month' }, cfg, new Date(NOW));
    if (!r.ok) throw new Error(r.error);
    expect(r.prompt.command).toBe('runway');
    expect(r.prompt.system).toContain('/runway instructions (today is 2026-12-04)');
    expect(r.prompt.system).toContain('Analysis, not financial, tax or legal advice.');
    expect(r.prompt.system).toContain('you cannot call tools');
    expect(r.prompt.user).toBe('cash 120000, burn 15000 a month');
  });

  it('treats a plain question as /analyze and appends the account and pasted data', () => {
    const r = buildAdvisorPrompt({ line: 'which month grew most?', data: 'month,revenue\n2026-10,44500', account: '{"pnl":1}' }, cfg, new Date(NOW));
    if (!r.ok) throw new Error(r.error);
    expect(r.prompt.command).toBe('analyze');
    expect(r.prompt.user).toContain('which month grew most?');
    expect(r.prompt.user).toContain('My b1dz account snapshot (JSON, USD):\n{"pnl":1}');
    expect(r.prompt.user).toContain('Data I pasted:\nmonth,revenue');
  });

  it('refuses /board, unknown commands, empty lines and oversized data', () => {
    expect(buildAdvisorPrompt({ line: '/board should we hire?' }, cfg)).toEqual({ ok: false, status: 400, error: BOARD_NOTE });
    const unknown = buildAdvisorPrompt({ line: '/taxes 2026' }, cfg);
    expect(unknown.ok === false && unknown.error).toContain('unknown command /taxes');
    expect(buildAdvisorPrompt({ line: '   ' }, cfg).ok).toBe(false);
    const big = buildAdvisorPrompt({ line: '/spend', data: 'x'.repeat(1001) }, cfg);
    expect(big.ok === false && big.error).toContain('data is too long');
  });
});

describe('cost and the closing lines', () => {
  it('prices paid fallbacks and never c0mpute', () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(advisorCostUsd('c0mpute', 'qwen3.8:9b', usage)).toBe(0);
    expect(advisorCostUsd('openai', 'gpt-5-mini', usage)).toBeCloseTo(2.25);
    expect(advisorCostUsd('anthropic', 'claude-haiku-5-5', usage)).toBeCloseTo(0.6);
  });

  it('always carries the disclaimer, and the c0mpute line only for a c0mpute answer', () => {
    const viaC0mpute = finishAdvisorAnswer('Runway is 8 months.', 'c0mpute');
    expect(viaC0mpute).toContain('Analysis, not financial, tax or legal advice.');
    expect(viaC0mpute).toContain('Analyzed on c0mpute: https://c0mpute.com/advisor/finance?ref=profullstack');
    const viaClaude = finishAdvisorAnswer('Runway is 8 months.\n\nAnalysis, not financial, tax or legal advice.', 'anthropic');
    expect(viaClaude.match(/not financial, tax or legal advice/g)).toHaveLength(1);
    expect(viaClaude).not.toContain('Analyzed on c0mpute');
  });
});

describe('askAdvisor', () => {
  it('answers 402 without calling a model when the plugin is not bought', async () => {
    const f = fake({ install: null });
    const out = await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect(out.status).toBe(402);
    expect(out.body).toMatchObject({ error: NOT_SUBSCRIBED, reason: 'not_installed', storeUrl: '/store#advisors' });
    expect(f.calls).toHaveLength(0);
  });

  it('answers 402 "expired" once paid_until has passed', async () => {
    const f = fake({ install: { status: 'active', paid_until: new Date(NOW - DAY).toISOString() } });
    const out = await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect(out).toMatchObject({ status: 402, body: { reason: 'expired' } });
    expect(f.calls).toHaveLength(0);
  });

  it('runs a command for a subscriber and records the answer', async () => {
    const f = fake();
    const out = await askAdvisor('u1', { command: '/runway cash 120000, burn 15000' }, f.deps, cfg);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ command: 'runway', provider: 'c0mpute', usedAccount: false, allowance: { todayQueries: 1, dailyQueries: 3, paidUntil: paid.paid_until } });
    expect((out.body as { answer: string }).answer).toContain('Analyzed on c0mpute');
    expect(f.calls[0].only).toBeUndefined();
    expect(f.snapshots).toBe(0);
    expect(f.recorded).toEqual([{ userId: 'u1', model: 'c0mpute:qwen3.8:9b', inputTokens: 2000, outputTokens: 500, costUsd: 0 }]);
  });

  it('adds the account snapshot only when asked', async () => {
    const f = fake();
    const out = await askAdvisor('u1', { command: '/pnl last 30 days', includeAccount: true }, f.deps, cfg);
    expect(out.body).toMatchObject({ usedAccount: true });
    expect(f.snapshots).toBe(1);
    expect(f.calls[0].user).toContain('"netUsd":412.5');
  });

  it('does not read the account for a command it is going to refuse', async () => {
    const f = fake();
    const out = await askAdvisor('u1', { command: '/board hire?', includeAccount: true }, f.deps, cfg);
    expect(out.status).toBe(400);
    expect(f.snapshots).toBe(0);
    expect(f.calls).toHaveLength(0);
  });

  it('stops at the daily limit', async () => {
    const f = fake({ todayQueries: 3 });
    const out = await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect(out).toMatchObject({ status: 429, body: { reason: 'daily_limit' } });
    expect(f.calls).toHaveLength(0);
  });

  it('keeps to c0mpute once the month\'s paid-fallback cost reaches the cap', async () => {
    const f = fake({ monthPaidCostUsd: 5 });
    await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect(f.calls[0].only).toEqual(['c0mpute']);
  });

  it('records what a paid fallback cost', async () => {
    const f = fake({ provider: 'openai', model: 'gpt-5-mini' });
    const out = await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect((out.body as { answer: string }).answer).not.toContain('Analyzed on c0mpute');
    expect(f.recorded[0].model).toBe('openai:gpt-5-mini');
    expect(f.recorded[0].costUsd).toBeCloseTo((2000 * 0.25 + 500 * 2) / 1e6);
  });

  it('answers 502 and records nothing when no provider answers', async () => {
    const f = fake({ fail: true });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = await askAdvisor('u1', { command: '/runway' }, f.deps, cfg);
    expect(out.status).toBe(502);
    expect(f.recorded).toHaveLength(0);
  });
});

describe('market data for a ticker the question names', () => {
  const nvda = { kind: 'security', label: 'NVDA', dashboard: 'company', params: { symbol: 'NVDA' } };
  function market(found: Record<string, typeof nvda | undefined> = { nvidia: nvda }) {
    const seen: string[] = [];
    const ran: string[] = [];
    const deps: MarketDeps = {
      search: async (q) => {
        seen.push(q);
        const hit = found[q.toLowerCase()];
        return hit ? [{ kind: 'dashboard', label: 'x', dashboard: 'x' }, hit] : [];
      },
      cardsFor: () => ['equities.overview', 'equities.financials', 'technicals.summary', 'equities.advis0r', 'equities.extra'],
      runCard: async (id, params) => {
        ran.push(`${id}:${params.symbol}`);
        return id === 'equities.financials' ? null : `### ${id}\nSource: test, as of 2026-12-03\nprice 141.20`;
      },
    };
    return { deps, seen, ran };
  }

  it('looks up cashtags and tickers first, then content words, and skips filler', () => {
    expect(tickerCandidates('/analyze should i buy more nvidia stock?')).toEqual(['nvidia']);
    expect(tickerCandidates('/analyze is $amd or NVDA cheaper than intel now')).toEqual(['AMD', 'NVDA', 'amd', 'nvda']);
    expect(tickerCandidates('/runway cash 120000, burn 15000 a month')).toEqual([]);
  });

  it('runs at most four cards for the security and drops the empty ones', async () => {
    const m = market();
    const got = await marketContext('/analyze should i buy more nvidia stock?', m.deps);
    expect(got?.symbol).toBe('NVDA');
    expect(m.ran).toEqual(['equities.overview:NVDA', 'equities.financials:NVDA', 'technicals.summary:NVDA', 'equities.advis0r:NVDA']);
    expect(got?.text.match(/### /g)).toHaveLength(3);
  });

  it('is null when the line names no security, without running a card', async () => {
    const m = market({});
    expect(await marketContext('/analyze which month grew most?', m.deps)).toBeNull();
    expect(m.ran).toHaveLength(0);
    expect(await marketContext('/runway cash 120000, burn 15000 a month', m.deps)).toBeNull();
  });

  it('reaches the model ahead of the account snapshot, and the answer names the ticker', async () => {
    const f = fake();
    f.deps.marketContext = async () => ({ symbol: 'NVDA', text: '### equities.overview\nprice 141.20' });
    const out = await askAdvisor('u1', { command: '/analyze should i buy more nvidia stock?', includeAccount: true }, f.deps, cfg);
    expect(out.body).toMatchObject({ marketSymbol: 'NVDA', usedAccount: true });
    const user = f.calls[0].user;
    expect(user).toContain('b1dz market data:\n### equities.overview');
    expect(user.indexOf('b1dz market data')).toBeLessThan(user.indexOf('My b1dz account snapshot'));
    expect(f.calls[0].system).toContain('Do not tell the user to buy, sell or hold');
  });

  it('still answers when the market lookup fails', async () => {
    const f = fake();
    f.deps.marketContext = async () => {
      throw new Error('search down');
    };
    const out = await askAdvisor('u1', { command: '/analyze how is NVDA valued?' }, f.deps, cfg);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ marketSymbol: null });
  });
});

describe('stripCharts', () => {
  it('removes a chart section with its heading, and keeps what follows', () => {
    const text = 'Findings: down 15%.\n\n---\n\n## Chart (optional HTML)\n\nBelow is a file. Host it via `/push hosting`.\n\n```html\n<!DOCTYPE html><svg></svg>\n```\n\nAnalysis, not financial, tax or legal advice.';
    expect(stripCharts(text)).toBe('Findings: down 15%.\n\nAnalysis, not financial, tax or legal advice.');
  });

  it('removes a bare or unfinished html block and leaves tables and other code alone', () => {
    expect(stripCharts('Answer.\n\n```html\n<div>cut off')).toBe('Answer.');
    const table = '| a | b |\n|---|---|\n| 1 | 2 |\n\n```text\ncash: 100\n```';
    expect(stripCharts(table)).toBe(table);
  });

  it('is applied to every answer', () => {
    expect(finishAdvisorAnswer('Runway is 8 months.\n\n```html\n<svg/>\n```', 'anthropic')).toBe('Runway is 8 months.\n\nAnalysis, not financial, tax or legal advice.');
  });
});
