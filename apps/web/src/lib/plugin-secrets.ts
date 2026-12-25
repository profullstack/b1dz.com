/** Rules for saving one plugin's secrets into the user's sealed blob. */
export interface SecretEdit {
  /** Every secret already in the vault, or null when it has not been opened. */
  stored: Record<string, string> | null;
  hasCipher: boolean;
  fields: Array<{ key: string; label: string }>;
  drafts: Record<string, string>;
  cleared: Record<string, true>;
}

/** The complete secret object to seal, or an error the user can act on. */
export function mergePluginSecrets({ stored, hasCipher, fields, drafts, cleared }: SecretEdit): Record<string, string> {
  // Saving replaces the whole blob: without the stored values it would erase every other key.
  if (hasCipher && !stored) throw new Error('your vault is locked. Click Unlock at the top of this page, then save again.');
  const merged: Record<string, string> = { ...(stored ?? {}) };
  for (const { key } of fields) {
    const draft = (drafts[key] ?? '').trim();
    if (cleared[key] && !draft) delete merged[key];
    else if (draft) merged[key] = draft;
  }
  const seen = new Map<string, string>();
  for (const { key, label } of fields) {
    const value = merged[key];
    if (!value) continue;
    const twin = seen.get(value);
    if (twin) throw new Error(`${twin} and ${label} are the same code. Copy the ${label} again and paste it here.`);
    seen.set(value, label);
  }
  return merged;
}

export type CheckResult = { status?: string; error?: string };

/** One line for the user after an exchange key was saved and tried. */
export function describeCheck(result: CheckResult): { ok: boolean; text: string } {
  switch (result.status) {
    case 'ready': return { ok: true, text: 'Saved. The key works.' };
    case 'locked': return { ok: true, text: 'Saved. Click "Unlock trading" above, then save again to test the key.' };
    case 'missing-keys': return { ok: false, text: 'Saved, but the key or the secret is still empty.' };
    case 'error': return { ok: false, text: `Saved, but the exchange refused it: ${result.error ?? 'unknown error'}` };
    default: return { ok: true, text: 'Saved. The key could not be tested right now.' };
  }
}
