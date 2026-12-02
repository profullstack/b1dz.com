/**
 * advis0r overlay: a pure mapping from an advis0r.com stock report onto the
 * equity engine's BUY sizing, modelled on the crypto aiSizeMultiplier.
 *
 *  - Buys only. Sells/exits are never blocked or shrunk (the caller does not
 *    consult the overlay for a sell).
 *  - score < minScore on a FRESH report -> the buy is skipped.
 *  - multiplier = clamp(0.5 + score/100 * confidence/100, 0.5, 1.5), applied
 *    to the per-trade USD. The engine's max-position and buying-power caps
 *    still bound the result, so this can never loosen an existing control.
 *  - A missing or stale report (or overlay off) is neutral: multiplier 1,
 *    never a block.
 */

export interface Advis0rOverlayConfig {
  enabled: boolean;
  /** 0..100; a fresh report scoring below this skips the buy. */
  minScore: number;
  /** A report older than this is ignored (neutral). */
  maxAgeDays: number;
}

export const DEFAULT_ADVIS0R_OVERLAY: Advis0rOverlayConfig = { enabled: true, minScore: 40, maxAgeDays: 14 };

export const ADVIS0R_SIZE_MIN = 0.5;
export const ADVIS0R_SIZE_MAX = 1.5;

export interface Advis0rView {
  /** 0..100 */
  score: number;
  /** 0..100 */
  confidence: number;
  /** Days since the report was generated; null when unknown (treated as stale). */
  ageDays: number | null;
}

export type Advis0rOverlay =
  | { action: 'skip'; multiplier: 0; reason: string }
  | { action: 'size'; multiplier: number; reason: string; neutral: boolean };

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** The size multiplier for a score/confidence pair (both 0..100). */
export function advis0rMultiplier(score: number, confidence: number): number {
  const s = clamp(Number.isFinite(score) ? score : 0, 0, 100) / 100;
  const c = clamp(Number.isFinite(confidence) ? confidence : 0, 0, 100) / 100;
  return clamp(ADVIS0R_SIZE_MIN + s * c, ADVIS0R_SIZE_MIN, ADVIS0R_SIZE_MAX);
}

const fmt = (n: number, d = 0) => n.toFixed(d);

/** Decide what advis0r does to one BUY. `view` null = no report. */
export function advis0rBuyOverlay(view: Advis0rView | null, cfg: Advis0rOverlayConfig): Advis0rOverlay {
  if (!cfg.enabled) return { action: 'size', multiplier: 1, neutral: true, reason: 'advis0r overlay off' };
  if (!view || !Number.isFinite(view.score) || !Number.isFinite(view.confidence)) {
    return { action: 'size', multiplier: 1, neutral: true, reason: 'advis0r: no report (neutral)' };
  }
  const maxAge = Number.isFinite(cfg.maxAgeDays) && cfg.maxAgeDays > 0 ? cfg.maxAgeDays : DEFAULT_ADVIS0R_OVERLAY.maxAgeDays;
  if (view.ageDays === null || !Number.isFinite(view.ageDays) || view.ageDays > maxAge) {
    const age = view.ageDays === null ? 'unknown age' : `${fmt(view.ageDays, 1)}d old`;
    return { action: 'size', multiplier: 1, neutral: true, reason: `advis0r: stale report (${age} > ${maxAge}d, neutral)` };
  }
  const minScore = Number.isFinite(cfg.minScore) ? cfg.minScore : DEFAULT_ADVIS0R_OVERLAY.minScore;
  if (view.score < minScore) {
    return { action: 'skip', multiplier: 0, reason: `advis0r score ${fmt(view.score, 1)} < min ${fmt(minScore)}` };
  }
  const multiplier = advis0rMultiplier(view.score, view.confidence);
  return {
    action: 'size',
    multiplier,
    neutral: false,
    reason: `advis0r ${fmt(view.score, 1)}/${fmt(view.confidence)} x${multiplier.toFixed(2)}`,
  };
}
