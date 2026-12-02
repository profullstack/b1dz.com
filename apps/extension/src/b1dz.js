// b1dz overlord: sign-in and the b1dz MCP client.
//
// Sign-in is OAuth 2.1 against b1dz.com (dynamic client registration, then the
// authorization code flow with PKCE S256 through chrome.identity). Two doors,
// one result:
//   - "Sign in with b1dz": the b1dz sign-in page (password, passkey or CoinPay).
//   - "Sign in with CoinPay": the same request with provider=coinpay, which sends
//     a signed-out person straight to CoinPay sign-in and back to b1dz.
// Either way the person ends on the b1dz consent screen and the extension holds a
// b1dz MCP access token (plus a rotating refresh token). Each grant is its own
// sub-account: read-only unless a trading budget is chosen on that screen.
// b1dz has no CLI device login, so there is no code sign-in here.
//
// Every read and action is a tool call on https://b1dz.com/api/agent/mcp.

export const SITE = "https://b1dz.com";
export const MCP_URL = `${SITE}/api/agent/mcp`;
export const SCOPE = "mcp";
/** Refresh this long before the access token runs out. */
export const REFRESH_EARLY_MS = 60_000;

// ── pure helpers (tested in b1dz.test.js) ────────────────────────────────

export function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomString(n = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

/** PKCE S256: a verifier and its challenge. */
export async function pkce() {
  const verifier = randomString(48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

/** The b1dz authorize URL; provider "coinpay" goes straight to CoinPay sign-in when signed out. */
export function authorizeUrl({ clientId, redirectUri, challenge, state, scope = SCOPE, provider }) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, scope });
  if (provider === "coinpay") q.set("provider", "coinpay");
  return `${SITE}/oauth/authorize?${q}`;
}

/** The code from the redirect the authorization server sent back, after checking state. */
export function codeFromRedirect(url, state) {
  const p = new URL(url).searchParams;
  if (p.get("error")) throw new Error(`sign-in refused: ${p.get("error_description") || p.get("error")}`);
  if (p.get("state") !== state) throw new Error("sign-in answer did not match the request (state)");
  const code = p.get("code");
  if (!code) throw new Error("sign-in answer had no code");
  return code;
}

/** A token endpoint answer as what we store. */
export function authFromTokens(j, { clientId, provider = "b1dz", now = Date.now() } = {}) {
  if (!j?.access_token) throw new Error("no access token in the answer");
  return {
    kind: "oauth",
    token: j.access_token,
    refresh: j.refresh_token || null,
    expiresAt: now + (Number(j.expires_in) > 0 ? Number(j.expires_in) : 3600) * 1000,
    clientId,
    provider,
    scope: j.scope || SCOPE,
    at: now,
  };
}

/** True when the access token is gone or about to be (and there is a refresh token to use). */
export function needsRefresh(auth, now = Date.now()) {
  return !!auth?.refresh && (!auth.expiresAt || auth.expiresAt - now < REFRESH_EARLY_MS);
}

/** A JSON-RPC answer from the MCP endpoint: plain JSON or one SSE `data:` event. */
export function parseRpc(text) {
  const t = text.trim();
  if (t.startsWith("{")) return JSON.parse(t);
  const data = t
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .join("");
  if (!data) throw new Error("empty answer from b1dz");
  return JSON.parse(data);
}

/** The text of a tools/call result, or an Error for a tool or protocol error. */
export function toolText(rpc) {
  if (rpc.error) throw Object.assign(new Error(rpc.error.message || "b1dz error"), { code: rpc.error.code });
  const r = rpc.result || {};
  const text = (r.content || [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  if (r.isError) {
    let msg = text;
    try {
      msg = JSON.parse(text).error || text;
    } catch {}
    throw new Error(msg || "the tool failed");
  }
  return text;
}

/** Tool text that is JSON, parsed; anything else as {text}. */
export function toolJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

export function fmtUsd(v, { sign = false } = {}) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "--";
  const abs = Math.abs(v);
  const s = abs >= 1000 ? abs.toLocaleString("en-US", { maximumFractionDigits: 0 }) : abs.toFixed(2);
  const pre = v < 0 ? "-" : sign && v > 0 ? "+" : "";
  return `${pre}$${s}`;
}

export function fmtPct(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

/** "up" | "down" | "flat" for colouring a number. */
export function tone(v) {
  return typeof v === "number" && v > 0 ? "up" : typeof v === "number" && v < 0 ? "down" : "flat";
}

/** Running total of a daily series, for the P&L curve. */
export function cumulative(series) {
  let sum = 0;
  return (series || []).map((d) => (sum += Number(d.netUsd) || 0));
}

function bounds(values) {
  const v = (values || []).filter((x) => Number.isFinite(x));
  return { v, min: Math.min(...v, 0), max: Math.max(...v, 0) };
}

/** An SVG path through `values` in a w x h box (y grows down); a flat line for 0 or 1 values. */
export function sparkPath(values, w = 300, h = 60, pad = 2) {
  const { v, min, max } = bounds(values);
  if (v.length < 2) return `M0 ${h / 2} L${w} ${h / 2}`;
  const span = max - min || 1;
  const x = (i) => ((i / (v.length - 1)) * w).toFixed(1);
  const y = (val) => (pad + (1 - (val - min) / span) * (h - 2 * pad)).toFixed(1);
  return v.map((val, i) => `${i ? "L" : "M"}${x(i)} ${y(val)}`).join(" ");
}

/** Where 0 sits in the same box, for the baseline. */
export function zeroY(values, h = 60, pad = 2) {
  const { v, min, max } = bounds(values);
  if (v.length < 2) return h / 2;
  return pad + (1 - (0 - min) / (max - min || 1)) * (h - 2 * pad);
}

/** advis0r has a card per asset class: a pair (BTC-USD, ETH/USD) is crypto, anything else a stock. */
export function advis0rCard(symbol) {
  return /[-/]/.test(String(symbol)) ? "crypto.advis0r" : "equities.advis0r";
}

/**
 * The exact words a confirm() shows before anything that trades. Every money
 * action goes through here so the person always reads what will happen.
 */
export function describeAction(name, a = {}, ctx = {}) {
  if (name === "place_order") {
    return `Place a REAL crypto market BUY of ${fmtUsd(Number(a.usd))} of ${String(a.pair).toUpperCase()}${a.exchange ? ` on ${a.exchange}` : " on the best exchange"}?\n\nThe b1dz engine queues it, re-checks risk and this connection's budget, then spends real money. There is no undo.`;
  }
  if (name === "place_stock_order") {
    const money = ctx.paper === false ? "REAL MONEY (live account)" : ctx.paper === true ? "paper account (no real money)" : "your broker account";
    const size = a.notionalUsd ? `${fmtUsd(Number(a.notionalUsd))} of` : `${a.qty} share${Number(a.qty) === 1 ? "" : "s"} of`;
    const kind = a.type === "limit" ? `LIMIT at ${fmtUsd(Number(a.limitPrice))}, ${a.tif || "day"}` : "MARKET";
    return `${String(a.side).toUpperCase()} ${size} ${String(a.symbol).toUpperCase()}, ${kind}, at ${ctx.broker || "your broker"}: ${money}?\n\nThis sends the order to the broker now.`;
  }
  if (name === "cancel_stock_order") {
    return `Cancel open order ${a.orderId}${ctx.label ? ` (${ctx.label})` : ""} at ${ctx.broker || "your broker"}?`;
  }
  return null;
}

// ── storage ──────────────────────────────────────────────────────────────

const store = () => globalThis.chrome?.storage?.local;
export async function getAuth() {
  const s = store();
  return s ? (await s.get("auth")).auth || null : null;
}
export async function setAuth(auth) {
  await store().set({ auth });
}
export async function getPrefs() {
  const s = store();
  const p = (s && (await s.get("prefs")).prefs) || {};
  return { mode: p.mode === "control" ? "control" : "overview", tab: p.tab || "overview", refreshSec: Number(p.refreshSec) || 20 };
}
export async function setPrefs(patch) {
  const cur = await getPrefs();
  await store().set({ prefs: { ...cur, ...patch } });
}

/** Revokes the grant at b1dz (ends its sub-account too) and forgets it here. */
export async function signOut() {
  const a = await getAuth();
  const token = a?.refresh || a?.token;
  if (token) {
    await fetch(`${SITE}/api/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, client_id: a.clientId || "" }) }).catch(() => {});
  }
  await store().remove("auth");
}

// ── OAuth 2.1 (runs in the background service worker: the sign-in window steals focus) ──

async function oauthClient(redirectUri) {
  const s = store();
  const saved = (await s.get("oauthClient")).oauthClient;
  if (saved?.redirectUri === redirectUri && saved.clientId) return saved.clientId;
  const r = await fetch(`${SITE}/api/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "b1dz overlord (browser extension)", client_uri: "https://b1dz.com", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.client_id) throw new Error(`could not register with b1dz.com: ${j.error_description || j.error || r.status}`);
  await s.set({ oauthClient: { clientId: j.client_id, redirectUri } });
  return j.client_id;
}

async function tokenRequest(body) {
  const r = await fetch(`${SITE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || j.error || `token endpoint said ${r.status}`), { code: j.error || r.status });
  return j;
}

/** provider: "b1dz" (the b1dz sign-in page) or "coinpay" (straight to CoinPay, then b1dz consent). */
export async function signInOAuth(provider = "b1dz") {
  const identity = globalThis.chrome?.identity;
  if (!identity?.launchWebAuthFlow) throw new Error("this browser has no chrome.identity, so it cannot run the sign-in window");
  const redirectUri = identity.getRedirectURL("oauth");
  const clientId = await oauthClient(redirectUri);
  const { verifier, challenge } = await pkce();
  const state = randomString(16);
  const back = await identity.launchWebAuthFlow({ url: authorizeUrl({ clientId, redirectUri, challenge, state, provider }), interactive: true });
  const code = codeFromRedirect(back, state);
  const j = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier });
  const auth = authFromTokens(j, { clientId, provider });
  await setAuth(auth);
  return auth;
}

let refreshing = null;
/**
 * Swap the refresh token for a new pair. Refresh tokens rotate and a reused one
 * is refused, so only the service worker calls this, one at a time.
 */
export async function refreshAuth() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const a = await getAuth();
    if (!a?.refresh) throw Object.assign(new Error("sign in again"), { code: "signed_out" });
    try {
      const j = await tokenRequest({ grant_type: "refresh_token", refresh_token: a.refresh, client_id: a.clientId || "" });
      const next = authFromTokens(j, { clientId: a.clientId, provider: a.provider });
      await setAuth(next);
      return next;
    } catch (e) {
      if (e.code === "invalid_grant") {
        await store().remove("auth");
        throw Object.assign(new Error("your b1dz sign-in ended: sign in again"), { code: "signed_out" });
      }
      throw e;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// ── MCP ──────────────────────────────────────────────────────────────────

/** Set by the background worker; pages ask it to refresh instead of racing it. */
export const runtime = { refresh: null };

async function freshAuth(force = false) {
  let auth = await getAuth();
  if (!auth?.token) throw Object.assign(new Error("sign in first"), { code: "signed_out" });
  if (force || needsRefresh(auth)) {
    if (runtime.refresh) auth = await runtime.refresh();
    else {
      const r = await chrome.runtime.sendMessage({ type: "refresh" });
      if (!r?.ok) throw Object.assign(new Error(r?.error || "sign in again"), { code: r?.code || "signed_out" });
      auth = await getAuth();
    }
  }
  return auth;
}

let rpcId = 1;
async function post(token, name, args) {
  const r = await fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  });
  return { status: r.status, rpc: parseRpc(await r.text()) };
}

/** One MCP tool call; refreshes the token once if b1dz says it ran out. */
export async function callTool(name, args = {}) {
  let auth = await freshAuth();
  let { status, rpc } = await post(auth.token, name, args);
  if (status === 401 || rpc.error?.code === -32001) {
    if (!auth.refresh) throw Object.assign(new Error("your b1dz sign-in ended: sign in again"), { code: "signed_out" });
    auth = await freshAuth(true);
    ({ status, rpc } = await post(auth.token, name, args));
    if (status === 401 || rpc.error?.code === -32001) throw Object.assign(new Error("your b1dz sign-in ended: sign in again"), { code: "signed_out" });
  }
  if (status === 402) throw new Error(`${rpc.error?.message || "payment required"}: add agent credit at b1dz.com/pricing`);
  return toolText(rpc);
}

export async function callJson(name, args = {}) {
  return toolJson(await callTool(name, args));
}
