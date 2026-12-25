import { describe, expect, it } from 'vitest';
import { describeCheck, mergePluginSecrets } from './plugin-secrets';

const fields = [{ key: 'G_KEY', label: 'API key' }, { key: 'G_SECRET', label: 'API secret' }];
const base = { stored: { OTHER: 'o', G_KEY: 'k' }, hasCipher: true, fields, drafts: {}, cleared: {} };

describe('mergePluginSecrets', () => {
  it('keeps other secrets and trims the new one', () => {
    expect(mergePluginSecrets({ ...base, drafts: { G_SECRET: ' s\n' } })).toEqual({ OTHER: 'o', G_KEY: 'k', G_SECRET: 's' });
  });
  it('refuses the same code in both boxes, typed or stored', () => {
    expect(() => mergePluginSecrets({ ...base, drafts: { G_SECRET: 'k ' } })).toThrow(/API key and API secret are the same code/);
  });
  it('refuses to save over secrets it could not open', () => {
    expect(() => mergePluginSecrets({ ...base, stored: null, drafts: { G_SECRET: 's' } })).toThrow(/vault is locked/);
    expect(mergePluginSecrets({ ...base, stored: null, hasCipher: false, drafts: { G_SECRET: 's' } })).toEqual({ G_SECRET: 's' });
  });
  it('clears a value, unless a new one was typed', () => {
    expect(mergePluginSecrets({ ...base, cleared: { G_KEY: true } })).toEqual({ OTHER: 'o' });
    expect(mergePluginSecrets({ ...base, cleared: { G_KEY: true }, drafts: { G_KEY: 'n' } })).toEqual({ OTHER: 'o', G_KEY: 'n' });
  });
});

it('describeCheck says whether the key works', () => {
  expect(describeCheck({ status: 'ready' })).toEqual({ ok: true, text: 'Saved. The key works.' });
  expect(describeCheck({ status: 'error', error: 'InvalidSignature' })).toMatchObject({ ok: false, text: expect.stringContaining('InvalidSignature') });
});
