// The overlord side panel: every view is MCP tool calls on b1dz.com, drawn with
// plain DOM (no innerHTML for anything b1dz returns).
import { advis0rCard, callJson, callTool, cumulative, describeAction, fmtPct, fmtUsd, getAuth, getPrefs, setPrefs, sparkPath, tone, zeroY } from "./b1dz.js";

const $ = (id) => document.getElementById(id);
const SITE = "https://b1dz.com";
const LIVE_TABS = new Set(["overview", "positions", "trades", "workers", "balances", "watchlist"]);

if (new URLSearchParams(location.search).has("popup")) document.body.classList.add("popup");

/** h("div", {class: "x", onclick}, "text", child, [children]) */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(tag === "svg" || attrs.svg ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false || k === "svg") continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
const s = (tag, attrs = {}, ...kids) => h(tag, { ...attrs, svg: true }, ...kids);

let prefs = { mode: "overview", tab: "overview", refreshSec: 20 };
let busy = false;
let lastBudget = null;

function status(text, err = false) {
  const el = $("status");
  el.textContent = text || "";
  el.className = err ? "status err" : "status";
}

function openSite(path) {
  chrome.tabs.create({ url: `${SITE}${path}` });
}

// ── frame ────────────────────────────────────────────────────────────────

async function boot() {
  prefs = await getPrefs();
  const auth = await getAuth();
  $("signedout").hidden = !!auth;
  $("app").hidden = !auth;
  $("modes").hidden = !auth;
  $("live").hidden = !auth;
  if (!auth) return;
  for (const b of $("modes").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.mode === prefs.mode));
  for (const b of $("tabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.tab === prefs.tab));
  banner();
  await render();
}

function banner(workers) {
  const el = $("banner");
  el.replaceChildren();
  if (workers?.locked) {
    el.append(h("div", { class: "banner" }, "Trading is locked (after a deploy or restart). Your workers are paused until you unlock with your passphrase.", h("button", { onclick: () => openSite("/settings") }, "Unlock at b1dz.com")));
  }
  if (prefs.mode === "control") {
    el.append(h("div", { class: "banner control" }, "Control mode: buttons here can place real orders. Every one shows exactly what it will do and asks first."));
  }
}

async function render(quiet = false) {
  if (busy) return;
  busy = true;
  $("live").classList.add("on");
  if (!quiet) status("loading…");
  const view = $("view");
  try {
    const node = await VIEWS[prefs.tab]();
    view.replaceChildren(node);
    status(`updated ${new Date().toLocaleTimeString()}`);
  } catch (e) {
    if (e.code === "signed_out") {
      await chrome.storage.local.remove("auth");
      return boot();
    }
    status(e.message, true);
    if (!quiet) view.replaceChildren(h("p", { class: "empty" }, `Could not load: ${e.message}`));
  } finally {
    busy = false;
    $("live").classList.remove("on");
  }
}

// ── pieces ───────────────────────────────────────────────────────────────

function stat(label, value, sub, cls) {
  return h("div", { class: "card stat" }, h("div", { class: "label" }, label), h("div", { class: `value num ${cls || ""}` }, value), sub ? h("div", { class: "sub" }, sub) : null);
}

function money(v, opts) {
  return h("span", { class: `num ${tone(v)}` }, fmtUsd(v, { sign: true, ...opts }));
}

function table(cols, rows, empty = "nothing here yet") {
  if (!rows.length) return h("p", { class: "empty" }, empty);
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.r ? "r" : null }, c.t)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, cols.map((c) => h("td", { class: c.r ? "r" : null }, c.v(r)))))),
  );
}

function pill(st) {
  return h("span", { class: `pill ${st}` }, st);
}

function ago(iso) {
  if (!iso) return "never";
  const sec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (sec < 90) return `${sec}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

/** Cumulative P&L line over daily bars. */
function pnlChart(series) {
  const W = 320, H = 90;
  const cum = cumulative(series);
  const daily = series.map((d) => d.netUsd);
  const maxAbs = Math.max(1e-9, ...daily.map((v) => Math.abs(v)));
  const bw = W / Math.max(1, series.length);
  const mid = zeroY(cum, H);
  const bars = series.map((d, i) => {
    const bh = (Math.abs(d.netUsd) / maxAbs) * (H / 3);
    return s("rect", { x: (i * bw + 1).toFixed(1), y: (d.netUsd >= 0 ? mid - bh : mid).toFixed(1), width: Math.max(1, bw - 2).toFixed(1), height: bh.toFixed(1), class: d.netUsd >= 0 ? "up" : "down" }, s("title", {}, `${d.day}: ${fmtUsd(d.netUsd, { sign: true })} (${d.trades} trades)`));
  });
  const last = cum[cum.length - 1] ?? 0;
  return s(
    "svg",
    { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Cumulative P&L over ${series.length} days: ${fmtUsd(last, { sign: true })}` },
    s("line", { x1: 0, x2: W, y1: mid.toFixed(1), y2: mid.toFixed(1), class: "base" }),
    bars,
    s("path", { d: sparkPath(cum, W, H), class: `line ${last >= 0 ? "up" : "down"}` }),
  );
}

async function act(name, args, ctx) {
  const words = describeAction(name, args, ctx);
  if (words && !confirm(words)) return null;
  status(`${name}…`);
  try {
    const out = await callJson(name, args);
    const msg = out.error || out.note || out.status || (out.result && (out.result.message || out.result.status)) || "done";
    alert(`b1dz answered: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
    await render(true);
    return out;
  } catch (e) {
    alert(`Not done: ${e.message}`);
    status(e.message, true);
    return null;
  }
}

function needsTradeNote(scopeName) {
  if (!lastBudget || (lastBudget.scopes || []).includes(scopeName)) return null;
  return h("p", { class: "fine warn" }, `This connection is read-only for ${scopeName === "trade:equity" ? "stocks" : "crypto"}. To trade from here, sign out, sign in again and give it a budget on the b1dz consent screen.`);
}

async function budget() {
  if (!lastBudget) lastBudget = await callJson("get_budget").catch(() => null);
  return lastBudget;
}

// ── views ────────────────────────────────────────────────────────────────

const VIEWS = {
  async overview() {
    const tz = new Date().getTimezoneOffset();
    const [pnl, st, bal] = await Promise.all([callJson("pnl_summary", { tzOffsetMinutes: tz, days: 30 }), callJson("trading_status"), callJson("venue_balances").catch(() => null)]);
    banner(st);
    const r = pnl.realized;
    const wl = (b) => `${b.trades} trades, ${b.wins}W ${b.losses}L, fees ${fmtUsd(b.feesUsd)}`;
    const running = st.workers.filter((w) => w.status === "running").length;
    return h(
      "div",
      {},
      h("h2", {}, "Earnings and losses"),
      h(
        "div",
        { class: "grid" },
        stat("Today", fmtUsd(r.today.netUsd, { sign: true }), wl(r.today), tone(r.today.netUsd)),
        stat("7 days", fmtUsd(r.d7.netUsd, { sign: true }), wl(r.d7), tone(r.d7.netUsd)),
        stat("30 days", fmtUsd(r.d30.netUsd, { sign: true }), wl(r.d30), tone(r.d30.netUsd)),
        stat("All time", fmtUsd(r.all.netUsd, { sign: true }), `fees ${fmtUsd(r.all.feesUsd)}`, tone(r.all.netUsd)),
        stat("Unrealized", fmtUsd(pnl.unrealized.usd, { sign: true }), `${pnl.unrealized.openPositions} open, ${fmtPct(pnl.unrealized.pct)}`, tone(pnl.unrealized.usd)),
        stat("Balances", bal ? fmtUsd(bal.totalUsd) : "--", bal ? `${bal.venues.filter((v) => v.connected).length} venues` : "unavailable"),
      ),
      h("h2", {}, "Last 30 days (bars daily, line cumulative)"),
      h("div", { class: "card" }, pnlChart(pnl.series)),
      pnl.engineToday.lossLimitHit ? h("p", { class: "warn" }, "Daily loss limit hit: the engine stopped opening trades for today.") : null,
      h("h2", {}, "Workers"),
      h("p", {}, `${running} of ${st.workers.length} running. `, st.daemonOnline ? h("span", { class: "up" }, "daemon online") : h("span", { class: "down" }, "daemon offline"), " ", h("a", { href: "#", onclick: (e) => (e.preventDefault(), go("workers")) }, "details")),
      h("p", { class: "fine dim" }, pnl.note),
    );
  },

  async positions() {
    const [pf, broker] = await Promise.all([callJson("get_portfolio"), callJson("broker_account").catch((e) => ({ error: e.message }))]);
    const control = prefs.mode === "control";
    if (control) await budget();
    const crypto = table(
      [
        { t: "pair", v: (p) => h("span", {}, p.pair, h("div", { class: "fine dim" }, p.exchange || "")) },
        { t: "entry", r: 1, v: (p) => fmtUsd(p.entryPrice) },
        { t: "now", r: 1, v: (p) => fmtUsd(p.currentPrice) },
        { t: "P&L", r: 1, v: (p) => h("span", {}, money(p.pnlUsd), h("div", { class: `fine ${tone(p.pnlPct)}` }, fmtPct(p.pnlPct))) },
        { t: "stop", r: 1, v: (p) => (p.stopPrice ? fmtUsd(p.stopPrice) : "") },
        ...(control ? [{ t: "", v: (p) => h("button", { onclick: () => buyMore(p) }, "buy more") }] : []),
      ],
      pf.positions || [],
      "No open crypto positions.",
    );
    const stocks = broker.error
      ? h("p", { class: "empty" }, broker.error)
      : h(
          "div",
          {},
          h("p", { class: "fine dim" }, `${broker.label || broker.broker} (${broker.paper ? "paper" : "LIVE money"}), buying power ${fmtUsd(broker.buyingPowerUsd)}${broker.session ? `, market ${broker.session}` : ""}`),
          table(
            [
              { t: "symbol", v: (p) => p.symbol },
              { t: "qty", r: 1, v: (p) => String(p.qty) },
              { t: "avg", r: 1, v: (p) => fmtUsd(p.avgEntry) },
              { t: "value", r: 1, v: (p) => fmtUsd(p.marketValue) },
              { t: "P&L", r: 1, v: (p) => money(p.marketValue - p.avgEntry * p.qty) },
              ...(control ? [{ t: "", v: (p) => h("button", { class: "danger", onclick: () => sellStock(p, broker) }, "sell") }] : []),
            ],
            broker.positions || [],
            "No stock positions.",
          ),
          (broker.orders || []).some((o) => o.open) ? h("h2", {}, "Open stock orders") : null,
          table(
            [
              { t: "order", v: (o) => `${o.side} ${o.qty} ${o.symbol}` },
              { t: "type", v: (o) => (o.type === "limit" ? `limit ${fmtUsd(o.limitPrice)}` : o.type) },
              { t: "status", v: (o) => o.status },
              ...(control ? [{ t: "", v: (o) => h("button", { onclick: () => act("cancel_stock_order", { orderId: o.orderId, broker: broker.broker }, { broker: broker.label, label: `${o.side} ${o.qty} ${o.symbol}` }) }, "cancel") }] : []),
            ],
            (broker.orders || []).filter((o) => o.open),
            "",
          ),
        );
    return h(
      "div",
      {},
      h("h2", {}, "Crypto (b1dz engine)"),
      h("p", { class: "fine dim" }, `Engine day P&L ${fmtUsd(pf.dailyPnl, { sign: true })} ${fmtPct(pf.dailyPnlPct)}`),
      crypto,
      control ? needsTradeNote("trade:crypto") : null,
      control ? h("p", { class: "fine dim" }, "Crypto exits are the engine's job (stops and targets); the MCP has no crypto sell.") : null,
      h("h2", {}, "Stocks (your broker)"),
      stocks,
      control && !broker.error ? needsTradeNote("trade:equity") : null,
    );
  },

  async trades() {
    const t = await callJson("recent_trades", { limit: 50 });
    const control = prefs.mode === "control";
    if (control) await budget();
    return h(
      "div",
      {},
      control ? tickets() : null,
      t.pendingAgentOrders.length ? h("h2", {}, "Queued agent buys") : null,
      t.pendingAgentOrders.length ? table([{ t: "pair", v: (q) => q.pair }, { t: "usd", r: 1, v: (q) => fmtUsd(q.usd) }, { t: "queued", v: (q) => ago(q.enqueuedAt) }], t.pendingAgentOrders) : null,
      h("h2", {}, "Closed crypto trades"),
      table(
        [
          { t: "pair", v: (x) => h("span", {}, x.pair, h("div", { class: "fine dim" }, `${x.exchange}${x.strategy ? `, ${x.strategy}` : ""}`)) },
          { t: "in / out", r: 1, v: (x) => h("span", {}, fmtUsd(x.entryPrice), h("div", { class: "fine dim" }, fmtUsd(x.exitPrice))) },
          { t: "net", r: 1, v: (x) => h("span", {}, money(x.netUsd), h("div", { class: "fine dim" }, `fee ${fmtUsd(x.feeUsd)}`)) },
          { t: "closed", r: 1, v: (x) => ago(x.closedAt) },
        ],
        t.closed,
        "No closed trades yet.",
      ),
      h("h2", {}, "Stock orders (equities worker)"),
      table(
        [
          { t: "order", v: (o) => `${o.side} ${o.symbol}` },
          { t: "status", v: (o) => `${o.status}${o.executed ? "" : " (not executed)"}` },
          { t: "note", v: (o) => o.note || "" },
          { t: "at", r: 1, v: (o) => ago(o.at) },
        ],
        t.stockOrders,
        "No stock orders.",
      ),
    );
  },

  async workers() {
    const st = await callJson("trading_status");
    banner(st);
    return h(
      "div",
      {},
      h("h2", {}, "Trading workers"),
      st.locked
        ? h("p", {}, h("button", { class: "primary", onclick: () => openSite("/settings") }, "Unlock trading at b1dz.com/settings"), h("span", { class: "fine dim" }, " Your passphrase never leaves b1dz.com, so unlocking happens there."))
        : null,
      h(
        "div",
        { class: "stack" },
        st.workers.map((w) =>
          h(
            "div",
            { class: "card worker" },
            h("span", {}, w.label),
            pill(w.status),
            h("span", { class: "meta" }, `last tick ${ago(w.lastTickAt)}${w.version ? `, v${w.version}` : ""}${w.lockReason ? `, ${w.lockReason}` : ""}`),
          ),
        ),
      ),
      h("h2", {}, "Exchanges (crypto engine)"),
      table(
        [
          { t: "exchange", v: (e) => e.exchange },
          { t: "ready", r: 1, v: (e) => String(e.readyPairs) },
          { t: "open", r: 1, v: (e) => String(e.openPositions) },
          { t: "blocked", v: (e) => (e.blockedReason ? h("span", { class: "warn" }, e.blockedReason) : h("span", { class: "dim" }, "no")) },
        ],
        st.engine.exchanges,
        "No exchange data.",
      ),
      st.engine.lastSignal ? h("p", { class: "fine dim" }, `Last signal: ${st.engine.lastSignal}`) : null,
      h("h2", {}, "Your strategies running live"),
      table([{ t: "strategy", v: (x) => x.name }, { t: "assets", v: (x) => (x.assetClasses || []).join(", ") }, { t: "status", v: (x) => pill(x.status === "active" ? "running" : x.status) }], st.liveStrategies || [], "None: the built-in engine trades."),
      h("p", { class: "row" }, h("button", { onclick: () => openSite("/store") }, "Strategy store"), h("button", { onclick: () => openSite("/console") }, "Open console")),
      h("p", { class: "fine dim" }, "Starting, pausing and unlocking workers happen on b1dz.com; the MCP connection can read their state but not change it."),
    );
  },

  async balances() {
    const b = await callJson("venue_balances");
    return h(
      "div",
      {},
      h("h2", {}, "Total"),
      h("div", { class: "grid" }, stat("All venues", fmtUsd(b.totalUsd), b.note)),
      b.venues.map((v) =>
        h(
          "div",
          {},
          h("h2", {}, `${v.venue} ${v.connected ? `· ${fmtUsd(v.totalUsd)}` : "· not linked"}`),
          v.error ? h("p", { class: "warn fine" }, v.error) : null,
          v.connected ? table([{ t: "asset", v: (x) => x.asset }, { t: "amount", r: 1, v: (x) => String(Number(x.amount.toFixed(8))) }, { t: "usd", r: 1, v: (x) => (x.priced ? fmtUsd(x.usd) : "unpriced") }], v.holdings, "empty") : null,
        ),
      ),
    );
  },

  async watchlist() {
    const [wl, al] = await Promise.all([callJson("watchlist_get"), callJson("recent_alerts", { limit: 15 })]);
    const symbols = wl.symbols || wl.watchlist || (Array.isArray(wl) ? wl : []);
    const prices = symbols.length ? await callTool("research_card", { id: "overview.watchlist", params: { symbols: symbols.join(",") } }).catch((e) => `prices unavailable: ${e.message}`) : "";
    const control = prefs.mode === "control";
    const input = h("input", { placeholder: "NVDA, BTC-USD", "aria-label": "tickers" });
    const edit = async (kind) => {
      const list = input.value.split(/[\s,]+/).filter(Boolean);
      if (!list.length) return;
      await callJson("watchlist_edit", { [kind]: list });
      await render(true);
    };
    return h(
      "div",
      {},
      h("h2", {}, `Watchlist (${symbols.length})`),
      symbols.length ? h("pre", { class: "card" }, prices) : h("p", { class: "empty" }, "Empty: add tickers here or at b1dz.com/terminal."),
      control ? h("div", { class: "row" }, input, h("button", { onclick: () => edit("add") }, "add"), h("button", { onclick: () => edit("remove") }, "remove")) : null,
      control ? h("p", { class: "fine dim" }, "A watchlist never trades; it is a list to look at.") : null,
      h("h2", {}, "Alerts"),
      table([{ t: "", v: (a) => pill(a.level === "bad" ? "error" : a.level === "warn" ? "stale" : a.level === "good" ? "running" : "idle") }, { t: "alert", v: (a) => h("span", {}, a.text, h("div", { class: "fine dim" }, `${a.source}, ${ago(a.at)}`)) }], al.alerts, "No alerts."),
      h("h2", {}, "Engine activity"),
      al.activity.length ? h("pre", { class: "card" }, al.activity.map((l) => `${new Date(l.at).toLocaleTimeString()}  ${l.text}`).join("\n")) : h("p", { class: "empty" }, "No recent activity."),
    );
  },

  async advis0r() {
    const [wl, pf] = await Promise.all([callJson("watchlist_get").catch(() => ({})), callJson("get_portfolio").catch(() => ({}))]);
    const fromList = wl.symbols || wl.watchlist || [];
    const held = (pf.positions || []).map((p) => p.pair);
    const symbols = [...new Set([...held, ...fromList])].slice(0, 24);
    const out = h("div", {});
    const show = async (sym, btn) => {
      for (const b of chips.querySelectorAll("button")) b.classList.toggle("on", b === btn);
      out.replaceChildren(h("p", { class: "dim" }, `scoring ${sym}…`));
      try {
        const text = await callTool("research_card", { id: advis0rCard(sym), params: { symbol: sym } });
        out.replaceChildren(h("h2", {}, `${sym} · advis0r`), h("pre", { class: "card" }, text));
      } catch (e) {
        out.replaceChildren(h("p", { class: "empty" }, `${sym}: ${e.message}`));
      }
    };
    const chips = h("div", { class: "chips" }, symbols.map((sym) => h("button", { onclick: (e) => show(sym, e.currentTarget) }, sym)));
    const input = h("input", { placeholder: "AAPL or ETH-USD", "aria-label": "symbol" });
    const look = () => input.value.trim() && show(input.value.trim().toUpperCase(), null);
    input.addEventListener("keydown", (e) => e.key === "Enter" && look());
    if (symbols[0]) queueMicrotask(() => show(symbols[0], chips.querySelector("button")));
    return h(
      "div",
      {},
      h("h2", {}, "advis0r scores"),
      h("p", { class: "fine dim" }, "advis0r.com research scores for what you hold and watch. b1dz uses them to gate and size stock buys. Research only, not advice."),
      symbols.length ? chips : h("p", { class: "empty" }, "Nothing held or watched yet."),
      h("div", { class: "row" }, input, h("button", { onclick: look }, "score")),
      out,
    );
  },

  async account() {
    lastBudget = null;
    const b = await budget();
    const auth = await getAuth();
    const sel = h("select", { "aria-label": "refresh interval", onchange: async (e) => { prefs.refreshSec = Number(e.target.value); await setPrefs({ refreshSec: prefs.refreshSec }); schedule(); } }, [10, 20, 30, 60, 0].map((n) => h("option", { value: n, selected: n === prefs.refreshSec }, n ? `every ${n}s` : "off")));
    return h(
      "div",
      {},
      h("h2", {}, "This connection"),
      h("div", { class: "card stack" },
        h("p", {}, `Signed in with ${auth?.provider === "coinpay" ? "CoinPay" : "b1dz"} on ${new Date(auth?.at || Date.now()).toLocaleString()}.`),
        h("p", {}, "Permissions: ", (b?.scopes || []).join(", ") || "read"),
        b ? h("p", {}, `Trading budget: ${b.budgetUsd ? `${fmtUsd(b.budgetUsd)} per ${b.window}, ${fmtUsd(b.remainingUsd)} left` : "none (read-only)"}`) : null,
      ),
      h("p", { class: "fine dim" }, "Every connection is its own b1dz sub-account. Change or revoke it at b1dz.com/settings (Agents); signing out here revokes it too."),
      h("h2", {}, "Auto-refresh"),
      h("div", { class: "row" }, sel, h("span", { class: "fine dim" }, "only while this panel is open")),
      h("h2", {}, "b1dz.com"),
      h("div", { class: "row" }, h("button", { onclick: () => openSite("/dashboard") }, "Dashboard"), h("button", { onclick: () => openSite("/console") }, "Console"), h("button", { onclick: () => openSite("/terminal") }, "Terminal"), h("button", { onclick: () => openSite("/settings") }, "Settings")),
      h("h2", {}, ""),
      h("button", { class: "danger", onclick: signOutNow }, "Sign out and revoke"),
    );
  },
};

// ── control-mode actions ─────────────────────────────────────────────────

async function buyMore(p) {
  const usd = Number(prompt(`Buy more ${p.pair}: how many US dollars?`, "10"));
  if (!Number.isFinite(usd) || usd <= 0) return;
  await act("place_order", { pair: p.pair, usd, exchange: p.exchange || undefined, idempotencyKey: `overlord-${Date.now()}` });
}

async function sellStock(p, broker) {
  const qty = Number(prompt(`Sell ${p.symbol}: how many shares? (you hold ${p.qty})`, String(p.qty)));
  if (!Number.isFinite(qty) || qty <= 0) return;
  await act("place_stock_order", { symbol: p.symbol, side: "sell", qty, type: "market", broker: broker.broker }, { paper: broker.paper, broker: broker.label });
}

function tickets() {
  const cf = h("form", { class: "ticket card" },
    h("label", {}, "pair", h("input", { name: "pair", placeholder: "BTC-USD", required: true })),
    h("label", {}, "USD", h("input", { name: "usd", type: "number", min: "1", step: "any", required: true })),
    h("label", { class: "full" }, "exchange (optional)", h("select", { name: "exchange" }, ["", "kraken", "coinbase", "binance-us", "gemini"].map((x) => h("option", { value: x }, x || "best available")))),
    h("button", { class: "primary full", type: "submit" }, "Review crypto buy"),
  );
  cf.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(cf);
    await act("place_order", { pair: String(f.get("pair")).trim().toUpperCase(), usd: Number(f.get("usd")), exchange: f.get("exchange") || undefined, idempotencyKey: `overlord-${Date.now()}` });
  });
  const sf = h("form", { class: "ticket card" },
    h("label", {}, "symbol", h("input", { name: "symbol", placeholder: "AAPL", required: true })),
    h("label", {}, "side", h("select", { name: "side" }, h("option", { value: "buy" }, "buy"), h("option", { value: "sell" }, "sell"))),
    h("label", {}, "dollars (market)", h("input", { name: "notionalUsd", type: "number", min: "1", step: "any" })),
    h("label", {}, "or shares", h("input", { name: "qty", type: "number", min: "0", step: "any" })),
    h("label", {}, "type", h("select", { name: "type" }, h("option", { value: "market" }, "market"), h("option", { value: "limit" }, "limit"))),
    h("label", {}, "limit price", h("input", { name: "limitPrice", type: "number", min: "0", step: "any" })),
    h("button", { class: "primary full", type: "submit" }, "Review stock order"),
  );
  sf.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(sf);
    const a = { symbol: String(f.get("symbol")).trim().toUpperCase(), side: f.get("side"), type: f.get("type") };
    if (Number(f.get("notionalUsd")) > 0) a.notionalUsd = Number(f.get("notionalUsd"));
    if (Number(f.get("qty")) > 0) a.qty = Number(f.get("qty"));
    if (a.type === "limit") a.limitPrice = Number(f.get("limitPrice"));
    // Name the account (paper or live) in the confirm: read it first.
    const acct = await callJson("broker_account").catch(() => ({}));
    await act("place_stock_order", a, { paper: acct.paper, broker: acct.label || acct.broker });
  });
  return h("div", {}, h("h2", {}, "Crypto buy"), needsTradeNote("trade:crypto"), cf, h("h2", {}, "Stock order"), needsTradeNote("trade:equity"), sf);
}

// ── wiring ───────────────────────────────────────────────────────────────

function go(tab) {
  prefs.tab = tab;
  setPrefs({ tab });
  for (const b of $("tabs").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  render();
}

async function signOutNow() {
  if (!confirm("Sign out of b1dz overlord? This also revokes this connection at b1dz.com.")) return;
  await chrome.runtime.sendMessage({ type: "signout" });
  lastBudget = null;
  boot();
}

async function signIn(provider) {
  const el = $("signin-status");
  el.className = "status";
  el.textContent = provider === "coinpay" ? "opening CoinPay sign-in…" : "opening b1dz sign-in…";
  const r = await chrome.runtime.sendMessage({ type: "signin", provider });
  if (!r?.ok) {
    el.className = "status err";
    el.textContent = r?.error || "sign-in did not finish";
    return;
  }
  el.textContent = "";
  boot();
}

$("signin-b1dz").addEventListener("click", () => signIn("b1dz"));
$("signin-coinpay").addEventListener("click", () => signIn("coinpay"));
$("reload").addEventListener("click", () => render());
$("tabs").addEventListener("click", (e) => e.target.dataset?.tab && go(e.target.dataset.tab));
$("modes").addEventListener("click", async (e) => {
  const mode = e.target.dataset?.mode;
  if (!mode || mode === prefs.mode) return;
  prefs.mode = mode;
  await setPrefs({ mode });
  for (const b of $("modes").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.mode === mode));
  banner();
  render();
});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "signed-in") boot();
});

let timer = null;
function schedule() {
  clearInterval(timer);
  if (!prefs.refreshSec) return;
  timer = setInterval(async () => {
    if (document.visibilityState !== "visible" || !LIVE_TABS.has(prefs.tab) || !(await getAuth())) return;
    render(true);
  }, prefs.refreshSec * 1000);
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && LIVE_TABS.has(prefs.tab) && getAuth().then((a) => a && render(true)));

boot().then(schedule);
