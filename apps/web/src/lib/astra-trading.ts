import { ASTRA_TRADING_PLUGIN_ID } from '@b1dz/core/catalog';
import type { SupabaseClient } from '@supabase/supabase-js';
import snapshot from '@/data/astra-trading-files.json';

export const ASTRA_TRADING_PATH = '/astra-trading';
export const ASTRA_FORK = 'https://github.com/profullstack/awesome-astra-trading';
export const ASTRA_REVISION = snapshot.revision;
export const ASTRA_ARCHIVE = `${ASTRA_FORK}/archive/${ASTRA_REVISION}.zip`;
const RAW_BASE = `https://raw.githubusercontent.com/profullstack/awesome-astra-trading/${ASTRA_REVISION}/`;
const files = new Set(snapshot.files);

export const ASTRA_LEARNING_PATH = 'learning-map/README.md';

export function isAstraLesson(path: string): boolean {
  return files.has(path) && path.endsWith('.md');
}

export function astraLessonHref(path: string): string {
  return `${ASTRA_TRADING_PATH}?lesson=${encodeURIComponent(path)}`;
}

export function astraSourceHref(path: string): string {
  return `${ASTRA_FORK}/blob/${ASTRA_REVISION}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export async function readAstraLesson(path: string): Promise<string> {
  if (!isAstraLesson(path)) throw new Error('Unknown Astra Trading lesson');
  const response = await fetch(new URL(path, RAW_BASE), { cache: 'force-cache', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Astra Trading source returned ${response.status}`);
  return response.text();
}

/** Keep relative lessons in b1dz and resolve other repo assets at the pinned revision. */
export function astraLessonLink(href: string, lesson: string): string {
  if (href.startsWith('#')) return href === '#' ? href : `#lesson-${href.slice(1)}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return href;

  const base = 'https://astra-trading.invalid';
  try {
    const url = new URL(href, `${base}/${lesson}`);
    if (url.origin !== base) return '';
    const path = decodeURIComponent(url.pathname.slice(1));
    const index = `${path.replace(/\/$/, '')}/README.md`;
    const target = isAstraLesson(path) ? path : isAstraLesson(index) ? index : null;
    if (target) return astraLessonHref(target) + (url.hash ? `#lesson-${url.hash.slice(1)}` : '');
    if (files.has(path)) return astraSourceHref(path) + url.hash;
    return `${ASTRA_FORK}/tree/${ASTRA_REVISION}${url.pathname}${url.hash}`;
  } catch {
    return '';
  }
}

export function astraImageSource(href: string): string | undefined {
  const prefix = `${ASTRA_FORK}/blob/${ASTRA_REVISION}/`;
  const path = href.startsWith(prefix) ? href.slice(prefix.length) : '';
  if (files.has(path) && path.startsWith('assets/')) return `${RAW_BASE}${path}`;
}

export interface AstraInstall {
  status: string;
  paid_until: string | null;
}

export function hasAstraAccess(install: AstraInstall | null, now = Date.now()): boolean {
  return install?.status === 'active' && !!install.paid_until && Date.parse(install.paid_until) > now;
}

export async function getAstraInstall(db: SupabaseClient, userId: string): Promise<AstraInstall | null> {
  const { data, error } = await db.from('user_installed_plugins')
    .select('status, paid_until').eq('user_id', userId).eq('plugin_id', ASTRA_TRADING_PLUGIN_ID).maybeSingle();
  if (error) throw new Error(`Astra Trading access lookup: ${error.message}`);
  return data;
}
