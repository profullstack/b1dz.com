import { describe, it, expect } from 'vitest';
import { PLUGIN_CATALOG, listCatalog } from './plugin-catalog.js';

describe('plugin catalog', () => {
  it('lists all entries when called without a kind', () => {
    expect(listCatalog()).toEqual(PLUGIN_CATALOG);
    expect(listCatalog().length).toBeGreaterThan(0);
  });

  it('filters by kind', () => {
    const connectors = listCatalog('connector');
    const strategies = listCatalog('strategy');
    expect(connectors.every((e) => e.manifest.kind === 'connector')).toBe(true);
    expect(strategies.every((e) => e.manifest.kind === 'strategy')).toBe(true);
    const modules = listCatalog('module');
    expect(modules.every((e) => e.manifest.kind === 'module')).toBe(true);
    expect(connectors.length + strategies.length + modules.length).toBe(PLUGIN_CATALOG.length);
  });

  it('has unique plugin ids', () => {
    const ids = PLUGIN_CATALOG.map((e) => e.manifest.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every manifest has required fields', () => {
    for (const { manifest } of PLUGIN_CATALOG) {
      expect(manifest.id).toMatch(/^[a-z0-9-]+$/);
      expect(manifest.name.length).toBeGreaterThan(0);
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(['connector', 'strategy', 'module']).toContain(manifest.kind);
      expect(manifest.capabilities.length).toBeGreaterThan(0);
    }
  });

  it('every entry has a recognized status and pricing model', () => {
    const validStatuses = new Set(['ready', 'preview', 'coming-soon']);
    const validPricing = new Set(['free', 'subscription', 'revshare']);
    for (const entry of PLUGIN_CATALOG) {
      expect(validStatuses.has(entry.status)).toBe(true);
      expect(validPricing.has(entry.pricing.model)).toBe(true);
    }
  });

  it('every subscription has a positive monthly price', () => {
    const paid = PLUGIN_CATALOG.filter((e) => e.pricing.model === 'subscription');
    expect(paid.map((e) => e.manifest.id)).toContain('agentic-advisor-finance');
    for (const e of paid) {
      expect(e.pricing.model === 'subscription' && e.pricing.usdPerMonth).toBeGreaterThan(0);
    }
  });

  it('every connector encodes a venue, and DEX connectors also encode a chain', () => {
    for (const entry of listCatalog('connector')) {
      const caps = entry.manifest.capabilities;
      // venue: is the one invariant across CEX, DEX, and equity connectors.
      expect(caps.some((c) => c.startsWith('venue:'))).toBe(true);
      // chain: applies only to on-chain (DEX) connectors. CEX (market:spot)
      // and equity (asset:equity) connectors trade off-chain venues.
      const isOnChain = !caps.includes('asset:equity') && !caps.includes('market:spot');
      if (isOnChain) {
        expect(caps.some((c) => c.startsWith('chain:'))).toBe(true);
      }
    }
  });
});
