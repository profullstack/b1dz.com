import type { NextConfig } from 'next';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Load .env from the monorepo root before Next reads its own env. We can't
// import @b1dz/core here because Next 16's TS config loader is CJS and
// doesn't follow ESM .js specifiers used by workspace packages — so we
// inline the same logic.
function loadRootEnv() {
  let dir = process.cwd();
  for (let i = 0; i < 20; i++) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) break;
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
  const path = resolve(dir, '.env');
  if (!existsSync(path)) return;
  const proc = process as unknown as { loadEnvFile?: (p: string) => void };
  if (typeof proc.loadEnvFile === 'function') { try { proc.loadEnvFile(path); return; } catch {} }
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadRootEnv();

// Pragmatic CSP: Next.js injects inline bootstrap/JSON-LD scripts, so script-src
// keeps 'unsafe-inline'. connect-src stays broad (https/wss) for Supabase auth and
// exchange WebSocket feeds. frame-ancestors covers clickjacking.
/** Where live TV streams come from (HDTILT_URL points a dev build at a local stand-in). */
const tvOrigin = new URL(process.env.HDTILT_URL || 'https://hdtilt.com').origin;

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://crawlproof.com https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https: wss:${tvOrigin.startsWith('https:') ? '' : ` ${tvOrigin}`}`,
  // Live TV tile on /terminal: streams come from the viewer's hdtilt.com account;
  // hls.js and mpegts.js feed the <video> through blob: URLs and a blob: worker.
  `media-src 'self' blob: ${tvOrigin}`,
  "worker-src 'self' blob:",
  "frame-src 'self' https://crawlproof.com",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self' https://pit.world",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  typescript: { ignoreBuildErrors: true },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // CLI installer is piped into sh: serve it as a shell script, never cached long.
      {
        source: '/install.sh',
        headers: [
          { key: 'Content-Type', value: 'text/x-shellscript; charset=utf-8' },
          { key: 'Cache-Control', value: 'public, max-age=300' },
        ],
      },
    ];
  },
  // Reads its commands/*.md from disk next to its own source (import.meta.url),
  // so it must stay a real package on disk, not be bundled.
  serverExternalPackages: ['@profullstack/agentic-advisor-finance'],
  transpilePackages: [
    '@b1dz/advis0r-client',
    '@b1dz/ai-analyzer',
    '@b1dz/core',
    '@b1dz/research',
    '@b1dz/sdk',
    '@b1dz/source-nichedb',
    '@b1dz/source-strategies',
    '@b1dz/storage-json',
    '@b1dz/storage-supabase',
    '@b1dz/storage-b1dz-api',
  ],
  // Resolve .js imports to .ts in workspace packages (ESM TypeScript convention)
  webpack: (config) => {
    config.resolve = config.resolve || {};
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return config;
  },
};

export default config;
