'use client';

import { describeCheck, mergePluginSecrets, type CheckResult } from '@/lib/plugin-secrets';
import Link from 'next/link';
import { BrokerLinks } from '@/components/broker-links';
import { useEffect, useRef, useState } from 'react';
import { PLUGIN_CATALOG } from '@b1dz/core/catalog';
import { normalizeConfigSchema, splitConfigSchema, type PluginConfigField } from '@profullstack/pluginstore';
import {
  PlainTextRow,
  NumberRow,
  BoolRow,
  SecretRow,
  SectionShell,
  decryptSecretBlob,
  readPlainString,
  readPlainBool,
  saveSettings,
  type SettingsResponse,
  type VaultKey,
} from '../shared';

const SYSTEM_BOOLS: { key: string; label: string }[] = [
  { key: 'TRADING_ENABLED', label: 'Trading enabled (master on/off)' },
  { key: 'DEX_TRADE_EXECUTION', label: 'DEX trade execution (live signing)' },
  { key: 'ENABLE_PROXY', label: 'Enable HTTP proxy' },
];

// ── Types ────────────────────────────────────────────────────────────────────

interface InstalledRow {
  plugin_id: string;
  version: string;
  status: string;
  paid_until: string | null;
  installed_at: string;
  /** Set for builder strategies (`tsp:<id>`), which have no catalog entry. */
  name?: string;
  strategyId?: string;
}

/** Exchanges the daemon can test with a balance read after a save. */
const TESTABLE_EXCHANGES = new Set(['kraken', 'binance-us', 'gemini']);

// ── Main component ───────────────────────────────────────────────────────────

export function PluginsSection({
  data,
  cryptoKey,
  onSaved,
}: {
  data: SettingsResponse | null;
  cryptoKey: VaultKey | null;
  onSaved: (next: SettingsResponse) => void;
}) {
  const [rows, setRows] = useState<InstalledRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ pluginId: string; name: string } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (confirmTarget) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [confirmTarget]);

  // Shared secret state across all plugin panels
  const [decrypted, setDecrypted] = useState<Record<string, string> | null>(null);
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [pendingClear, setPendingClear] = useState<Record<string, true>>({});
  const [revealed, setRevealed] = useState<Record<string, true>>({});
  const [plainDrafts, setPlainDrafts] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [oauthProviders, setOauthProviders] = useState<Record<string, { supported: boolean; configured: boolean }>>({});

  // Which plugins support OAuth login (and whether the operator wired it).
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/oauth/providers', { cache: 'no-store' });
        if (res.ok) setOauthProviders(((await res.json()) as { providers?: Record<string, { supported: boolean; configured: boolean }> }).providers ?? {});
      } catch { /* non-fatal */ }
    })();
  }, []);

  const cryptoUnavailable = !cryptoKey || (data && data.cryptoConfigured === false);

  // Decrypt the secret blob once key + cipher are available
  useEffect(() => {
    if (!data?.cipher || !cryptoKey) return;
    let cancelled = false;
    void (async () => {
      try {
        const plain = await decryptSecretBlob(cryptoKey, data.cipher);
        if (!cancelled) setDecrypted(plain);
      } catch {
        // Leave it unopened: treating it as empty would let a save erase every key.
        if (!cancelled) setDecrypted(null);
      }
    })();
    return () => { cancelled = true; };
  }, [cryptoKey, data?.cipher]);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/store/installed', { cache: 'no-store' });
      if (!res.ok) throw new Error(`http ${res.status}`);
      const body = (await res.json()) as { installed: InstalledRow[] };
      setRows(body.installed ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  const uninstall = async (pluginId: string) => {
    setUninstalling(pluginId);
    try {
      const res = await fetch('/api/store/uninstall', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pluginId }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`${res.status}: ${t.slice(0, 100)}`);
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUninstalling(null);
    }
  };

  const toggleExpanded = (pluginId: string) =>
    setExpanded(e => ({ ...e, [pluginId]: !e[pluginId] }));

  const togglePlugin = async (pluginId: string, currentlyDisabled: boolean) => {
    setToggling(pluginId);
    try {
      const endpoint = currentlyDisabled ? '/api/store/enable' : '/api/store/disable';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pluginId }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`${res.status}: ${t.slice(0, 100)}`);
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setToggling(null);
    }
  };

  // ── Per-plugin save ────────────────────────────────────────────────────────

  const savePlugin = (fields: PluginConfigField[], pluginId: string) => async () => {
    if (!data) throw new Error('settings not loaded');
    const split = splitConfigSchema(fields);

    const plain: Record<string, string | number | boolean | null> = {};
    for (const { key } of split.strings) {
      const v = plainDrafts[key] !== undefined ? plainDrafts[key] : readPlainString(data, key);
      plain[key] = v.trim() || null;
    }
    for (const { key } of split.numbers) {
      const raw = plainDrafts[key] !== undefined ? plainDrafts[key] : String(data.plain[key] ?? '');
      plain[key] = raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
    }
    for (const { key } of split.bools) {
      plain[key] = plainDrafts[key] !== undefined
        ? plainDrafts[key] === 'true'
        : readPlainBool(data, key);
    }

    const merged = mergePluginSecrets({
      stored: decrypted, hasCipher: !!data.cipher, fields: split.secrets, drafts: secretDrafts, cleared: pendingClear,
    });

    const next = await saveSettings(
      { plain, secret: Object.keys(merged).length > 0 ? merged : null },
      { cryptoKey },
    );
    onSaved(next);
    setDecrypted(merged);

    // Clear drafts for only this plugin's fields
    const specKeys = new Set(fields.map(f => f.key));
    setSecretDrafts(d => { const n = { ...d }; for (const k of specKeys) delete n[k]; return n; });
    setPlainDrafts(d => { const n = { ...d }; for (const k of specKeys) delete n[k]; return n; });
    setPendingClear(p => { const n = { ...p }; for (const k of specKeys) delete n[k]; return n; });
    setRevealed(r => { const n = { ...r }; for (const k of specKeys) delete n[k]; return n; });
    if (!TESTABLE_EXCHANGES.has(pluginId)) return undefined;
    const res = await fetch('/api/settings/exchange-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ exchange: pluginId }),
    }).catch(() => null);
    return describeCheck(res?.ok ? await res.json().catch(() => ({})) as CheckResult : {});
  };

  // ── Field renderers ────────────────────────────────────────────────────────

  const renderSecret = (f: PluginConfigField) => {
    const stored = decrypted?.[f.key];
    return (
      <SecretRow
        key={f.key}
        field={f.key}
        label={f.label}
        hint={f.help ?? f.hint}
        multiline={f.multiline}
        isSet={!!stored}
        length={stored ? stored.length : undefined}
        revealed={revealed[f.key] ? stored : undefined}
        draft={secretDrafts[f.key] ?? ''}
        onDraft={v => setSecretDrafts(d => ({ ...d, [f.key]: v }))}
        onClear={() => {
          setPendingClear(p => ({ ...p, [f.key]: true }));
          setSecretDrafts(d => ({ ...d, [f.key]: '' }));
          setRevealed(r => { const n = { ...r }; delete n[f.key]; return n; });
        }}
        onReveal={async () => {
          if (!cryptoKey) throw new Error('encryption key not loaded');
          if (!decrypted && data?.cipher) setDecrypted(await decryptSecretBlob(cryptoKey, data.cipher));
          setRevealed(r => ({ ...r, [f.key]: true }));
        }}
        disabled={!!cryptoUnavailable}
      />
    );
  };

  const renderPlain = (f: PluginConfigField) => {
    const val = plainDrafts[f.key] !== undefined ? plainDrafts[f.key] : readPlainString(data!, f.key);
    return (
      <PlainTextRow
        key={f.key}
        field={f.key}
        label={f.label}
        hint={f.help ?? f.hint}
        value={val}
        onChange={v => setPlainDrafts(d => ({ ...d, [f.key]: v }))}
      />
    );
  };

  const renderNumber = (f: PluginConfigField) => {
    const val = plainDrafts[f.key] !== undefined
      ? plainDrafts[f.key]
      : String(data?.plain[f.key] ?? '');
    return (
      <NumberRow
        key={f.key}
        field={f.key}
        label={f.label}
        hint={f.help ?? f.hint}
        value={val === 'undefined' || val === 'null' ? '' : val}
        onChange={v => setPlainDrafts(d => ({ ...d, [f.key]: v }))}
      />
    );
  };

  const renderBool = (f: PluginConfigField) => {
    const val = plainDrafts[f.key] !== undefined
      ? plainDrafts[f.key] === 'true'
      : readPlainBool(data!, f.key);
    return (
      <BoolRow
        key={f.key}
        field={f.key}
        label={f.label}
        value={val}
        onChange={v => setPlainDrafts(d => ({ ...d, [f.key]: String(v) }))}
      />
    );
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const now = Date.now();

  return (
    <div className="space-y-4">
      <BrokerLinks />
      {data && (
        <SectionShell
          title="System"
          description="Global flags that apply across all plugins."
          onSave={async () => {
            const plain: Record<string, boolean> = {};
            for (const { key } of SYSTEM_BOOLS) {
              plain[key] = plainDrafts[key] !== undefined
                ? plainDrafts[key] === 'true'
                : readPlainBool(data, key);
            }
            const next = await saveSettings({ plain }, { cryptoKey });
            onSaved(next);
          }}
        >
          {SYSTEM_BOOLS.map(({ key, label }) => (
            <BoolRow
              key={key}
              field={key}
              label={label}
              value={plainDrafts[key] !== undefined ? plainDrafts[key] === 'true' : readPlainBool(data, key)}
              onChange={(v) => setPlainDrafts(d => ({ ...d, [key]: String(v) }))}
            />
          ))}
        </SectionShell>
      )}

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-semibold text-zinc-100">Installed Plugins</h2>
            <p className="text-xs text-zinc-500 mt-1">Plugins enabled for your account. Expand to configure plugin-specific settings.</p>
          </div>
          <Link href="/store" className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:border-orange-500 hover:text-orange-300 transition">
            Browse store →
          </Link>
        </div>

        {!cryptoKey && (
          <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span>Vault locked: API key fields are read-only until you unlock the vault with your passphrase.</span>
            <button
              type="button"
              className="rounded border border-amber-500/50 px-2 py-0.5 text-amber-200 hover:bg-amber-500/20"
              onClick={() => {
                document.getElementById('vault')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                document.getElementById('vault-passphrase')?.focus({ preventScroll: true });
              }}
            >
              Unlock vault ↑
            </button>
          </div>
        )}
        {error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300 mb-3">{error}</p>}
        {loading && <p className="text-sm text-zinc-500">loading…</p>}

        {!loading && rows.length === 0 && (
          <div className="rounded-lg border border-dashed border-zinc-700 py-8 text-center">
            <p className="text-sm text-zinc-500 mb-2">No plugins installed yet.</p>
            <Link href="/store" className="text-xs text-orange-400 hover:text-orange-300">Browse the store →</Link>
          </div>
        )}

        {rows.length > 0 && (
          <div className="divide-y divide-zinc-800">
            {rows.map((row) => {
              const entry = PLUGIN_CATALOG.find((e) => e.manifest.id === row.plugin_id);
              const name = entry?.manifest.name ?? row.name ?? row.plugin_id;
              const isFree = !row.paid_until;
              const expiresMs = row.paid_until ? new Date(row.paid_until).getTime() : null;
              const isDisabled = row.status === 'disabled';
              const isActive = row.status === 'active' && (expiresMs == null || expiresMs > now);
              const isExpired = !isDisabled && expiresMs != null && expiresMs <= now;
              const expiresLabel = expiresMs ? new Date(expiresMs).toLocaleDateString() : null;
              const installedLabel = new Date(row.installed_at).toLocaleDateString();
              const fields = normalizeConfigSchema(entry?.config_schema ?? []);
              const split = splitConfigSchema(fields);
              const hasSettings = fields.length > 0 && data !== null;
              const isExpanded = !!expanded[row.plugin_id];

              return (
                <div key={row.plugin_id}>
                  {/* Plugin header row */}
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-zinc-100 truncate">{name}</span>
                        <span className="text-[10px] font-mono text-zinc-600">{row.version}</span>
                      </div>
                      <div className="flex items-center gap-3 mt-0.5 text-[11px]">
                        <span className="text-zinc-500">installed {installedLabel}</span>
                        {isFree && <span className="text-emerald-400">free · never expires</span>}
                        {!isFree && isActive && expiresLabel && <span className="text-emerald-400">active until {expiresLabel}</span>}
                        {!isFree && isExpired && <span className="text-red-400">expired {expiresLabel}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {isExpired && (
                        <Link href="/store" className="text-xs text-amber-300 hover:text-amber-200">Renew →</Link>
                      )}
                      {hasSettings && (
                        <button
                          onClick={() => toggleExpanded(row.plugin_id)}
                          className="text-xs text-zinc-400 hover:text-orange-300 transition"
                        >
                          {isExpanded ? 'collapse ▲' : 'configure ▼'}
                        </button>
                      )}
                      {isFree && (
                        <button
                          onClick={() => setConfirmTarget({ pluginId: row.plugin_id, name })}
                          disabled={uninstalling === row.plugin_id}
                          className="text-xs text-zinc-600 hover:text-red-400 transition disabled:opacity-40"
                        >
                          {uninstalling === row.plugin_id ? 'removing…' : 'uninstall'}
                        </button>
                      )}
                      <label className="flex items-center gap-1.5 cursor-pointer" title={isDisabled ? 'Enable plugin' : 'Disable plugin'}>
                        <input
                          type="checkbox"
                          checked={!isDisabled}
                          disabled={isExpired || toggling === row.plugin_id}
                          onChange={() => void togglePlugin(row.plugin_id, isDisabled)}
                          className="accent-orange-500 cursor-pointer disabled:opacity-40"
                        />
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider ${
                          isDisabled
                            ? 'border-zinc-600/30 bg-zinc-800/50 text-zinc-500'
                            : isActive
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              : 'border-red-500/30 bg-red-500/10 text-red-300'
                        }`}>
                          {isDisabled ? 'disabled' : isActive ? 'active' : 'expired'}
                        </span>
                      </label>
                    </div>
                  </div>

                  {/* Inline plugin settings */}
                  {isExpanded && hasSettings && (
                    <div className="pb-4 pt-1 pl-2">
                        <SectionShell
                          title={`${name} settings`}
                          onSave={savePlugin(fields, row.plugin_id)}
                        >
                        {oauthProviders[row.plugin_id]?.supported && (
                          <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2">
                            <span className="text-xs text-sky-200">
                              Connect with OAuth — no need to paste keys below.
                              {!oauthProviders[row.plugin_id]?.configured && (
                                <span className="block text-[11px] text-amber-300/90">Operator hasn’t configured OAuth for this broker yet; paste credentials instead.</span>
                              )}
                            </span>
                            {oauthProviders[row.plugin_id]?.configured ? (
                              <a
                                href={`/api/oauth/${row.plugin_id}/start`}
                                className="shrink-0 rounded-lg bg-sky-500/80 hover:bg-sky-400 px-3 py-1.5 text-xs font-medium text-black transition"
                              >
                                Connect {name.split(/ — |: /)[0]}
                              </a>
                            ) : (
                              <span className="shrink-0 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-500">OAuth unavailable</span>
                            )}
                          </div>
                        )}
                        {split.secrets.map(renderSecret)}
                        {split.strings.map(renderPlain)}
                        {split.numbers.map(renderNumber)}
                        {split.bools.map(renderBool)}
                      </SectionShell>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Uninstall confirmation dialog */}
      <dialog
        ref={dialogRef}
        onClose={() => setConfirmTarget(null)}
        className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-zinc-700 bg-zinc-900 p-6 text-zinc-100 shadow-2xl backdrop:bg-black/60 max-w-sm w-full"
      >
        <h3 className="text-base font-semibold mb-2">Uninstall {confirmTarget?.name}?</h3>
        <p className="text-sm text-zinc-400 mb-5">
          This will remove the plugin and <span className="text-red-400 font-medium">permanently delete all its saved settings</span>. You will need to re-enter any API keys or config if you reinstall.
        </p>
        <div className="flex justify-end gap-3">
          <button
            onClick={() => setConfirmTarget(null)}
            className="rounded-lg border border-zinc-700 px-4 py-2 text-sm text-zinc-300 hover:border-zinc-500 transition"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              const id = confirmTarget?.pluginId;
              setConfirmTarget(null);
              if (id) void uninstall(id);
            }}
            className="rounded-lg bg-red-600 hover:bg-red-500 px-4 py-2 text-sm font-medium text-white transition"
          >
            Uninstall
          </button>
        </div>
      </dialog>
    </div>
  );
}
