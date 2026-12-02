import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  advis0rCard,
  authFromTokens,
  authorizeUrl,
  b64url,
  codeFromRedirect,
  cumulative,
  describeAction,
  fmtPct,
  fmtUsd,
  needsRefresh,
  parseRpc,
  pkce,
  sparkPath,
  tone,
  toolJson,
  toolText,
  zeroY,
} from "./b1dz.js";

describe("sign-in", () => {
  test("PKCE S256 challenge is the base64url sha256 of the verifier", async () => {
    const { verifier, challenge } = await pkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  });

  test("authorize URL carries PKCE, state and the mcp scope; CoinPay adds only the provider hint", () => {
    const base = { clientId: "c1", redirectUri: "https://abc.chromiumapp.org/oauth", challenge: "ch", state: "st" };
    const u = new URL(authorizeUrl(base));
    expect(u.origin + u.pathname).toBe("https://b1dz.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({ response_type: "code", client_id: "c1", redirect_uri: "https://abc.chromiumapp.org/oauth", code_challenge: "ch", code_challenge_method: "S256", state: "st", scope: "mcp" });
    const c = new URL(authorizeUrl({ ...base, provider: "coinpay" }));
    expect(c.origin + c.pathname).toBe("https://b1dz.com/oauth/authorize");
    expect(c.searchParams.get("provider")).toBe("coinpay");
    expect(new URL(authorizeUrl({ ...base, provider: "evil" })).searchParams.has("provider")).toBe(false);
  });

  test("the redirect is checked for state and errors", () => {
    expect(codeFromRedirect("https://abc.chromiumapp.org/oauth?code=xyz&state=st", "st")).toBe("xyz");
    expect(() => codeFromRedirect("https://abc.chromiumapp.org/oauth?code=xyz&state=other", "st")).toThrow("state");
    expect(() => codeFromRedirect("https://abc.chromiumapp.org/oauth?error=access_denied&state=st", "st")).toThrow("access_denied");
  });

  test("tokens are stored with their expiry and refreshed a minute early", () => {
    const now = 1_000_000;
    const a = authFromTokens({ access_token: "b1dz_oat_x", refresh_token: "b1dz_ort_y", expires_in: 3600, scope: "mcp" }, { clientId: "c1", provider: "coinpay", now });
    expect(a).toMatchObject({ token: "b1dz_oat_x", refresh: "b1dz_ort_y", expiresAt: now + 3_600_000, clientId: "c1", provider: "coinpay" });
    expect(needsRefresh(a, now)).toBe(false);
    expect(needsRefresh(a, now + 3_600_000 - 30_000)).toBe(true);
    expect(needsRefresh({ ...a, refresh: null }, now + 9e9)).toBe(false);
    expect(() => authFromTokens({})).toThrow();
  });
});

describe("MCP answers", () => {
  test("JSON or one SSE event", () => {
    const rpc = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"a":1}' }] } };
    expect(parseRpc(JSON.stringify(rpc))).toEqual(rpc);
    expect(parseRpc(`event: message\ndata: ${JSON.stringify(rpc)}\n\n`)).toEqual(rpc);
    expect(toolJson(toolText(rpc))).toEqual({ a: 1 });
    expect(toolJson("plain words")).toEqual({ text: "plain words" });
  });

  test("tool errors throw their message, protocol errors keep the code", () => {
    expect(() => toolText({ result: { isError: true, content: [{ type: "text", text: '{"error":"locked"}' }] } })).toThrow("locked");
    expect(() => toolText({ result: { isError: true, content: [{ type: "text", text: "plain failure" }] } })).toThrow("plain failure");
    try {
      toolText({ error: { code: -32001, message: "unauthorized" } });
    } catch (e) {
      expect(e.code).toBe(-32001);
    }
  });
});

describe("display", () => {
  test("money and percent", () => {
    expect(fmtUsd(12.5)).toBe("$12.50");
    expect(fmtUsd(-3.456, { sign: true })).toBe("-$3.46");
    expect(fmtUsd(4, { sign: true })).toBe("+$4.00");
    expect(fmtUsd(12345.6)).toBe("$12,346");
    expect(fmtUsd(null)).toBe("--");
    expect(fmtPct(1.234)).toBe("+1.23%");
    expect(fmtPct(undefined)).toBe("");
    expect([tone(1), tone(-1), tone(0), tone(null)]).toEqual(["up", "down", "flat", "flat"]);
  });

  test("P&L curve: cumulative series, path inside the box, zero line", () => {
    expect(cumulative([{ netUsd: 1 }, { netUsd: -3 }, { netUsd: 2 }])).toEqual([1, -2, 0]);
    const d = sparkPath([1, -2, 0], 300, 60, 0);
    expect(d.startsWith("M0.0 ")).toBe(true);
    const ys = [...d.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(60);
    expect(zeroY([1, -2, 0], 60, 0)).toBeCloseTo(20, 6);
    expect(sparkPath([], 300, 60)).toBe("M0 30 L300 30");
  });

  test("advis0r card by asset class", () => {
    expect(advis0rCard("BTC-USD")).toBe("crypto.advis0r");
    expect(advis0rCard("ETH/USD")).toBe("crypto.advis0r");
    expect(advis0rCard("AAPL")).toBe("equities.advis0r");
  });
});

describe("every money action names what it does", () => {
  test("crypto buy", () => {
    const t = describeAction("place_order", { pair: "btc-usd", usd: 25, exchange: "kraken" });
    expect(t).toContain("REAL crypto market BUY of $25.00 of BTC-USD on kraken");
    expect(t).toContain("no undo");
  });

  test("stock orders say live or paper", () => {
    expect(describeAction("place_stock_order", { symbol: "aapl", side: "buy", notionalUsd: 100 }, { paper: false, broker: "Alpaca" })).toBe("BUY $100.00 of AAPL, MARKET, at Alpaca: REAL MONEY (live account)?\n\nThis sends the order to the broker now.");
    expect(describeAction("place_stock_order", { symbol: "MSFT", side: "sell", qty: 2, type: "limit", limitPrice: 410, tif: "gtc" }, { paper: true, broker: "moomoo" })).toContain("SELL 2 shares of MSFT, LIMIT at $410.00, gtc, at moomoo: paper account (no real money)");
  });

  test("cancel names the order", () => {
    expect(describeAction("cancel_stock_order", { orderId: "o-1" }, { broker: "Alpaca", label: "buy 1 AAPL" })).toBe("Cancel open order o-1 (buy 1 AAPL) at Alpaca?");
  });

  test("the panel confirms before every money tool it can call", () => {
    const src = readFileSync(new URL("./sidepanel.js", import.meta.url), "utf8");
    // Every money tool goes through act(), and act() confirms with describeAction first.
    for (const name of ["place_order", "place_stock_order", "cancel_stock_order"]) {
      const direct = new RegExp(`callJson\\("${name}"|callTool\\("${name}"`);
      expect(direct.test(src)).toBe(false);
      expect(src).toContain(`act("${name}"`);
    }
    expect(src).toMatch(/const words = describeAction\(name, args, ctx\);\s*\n\s*if \(words && !confirm\(words\)\) return null;/);
  });
});

describe("manifest", () => {
  test("side panel app named b1dz overlord, only b1dz.com access", () => {
    const m = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(m.name).toBe("b1dz overlord");
    expect(m.side_panel.default_path).toBe("sidepanel.html");
    expect(m.permissions.sort()).toEqual(["identity", "sidePanel", "storage"]);
    expect(m.host_permissions).toEqual(["https://b1dz.com/*"]);
    const v = m.version.split(".").map(Number);
    expect(v[0] > 0 || v[1] > 11).toBe(true);
  });
});
