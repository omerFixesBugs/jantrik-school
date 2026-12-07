import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { apiRewrites } from './src/lib/api/rewrites';

// Single root .env for the monorepo (cwd is apps/web when run via pnpm/turbo).
// Not @next/env's loadEnvConfig: Next has already called it for apps/web by now, and a second
// call returns that cached (empty) result without reading this file; its forceReload option
// would reset process.env to an older snapshot. Node's loader never overrides variables that
// are already set (shell, CI), and CI has no .env file at all.
try {
  process.loadEnvFile(path.resolve(process.cwd(), '../../.env'));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// Dev only (DEV_LAN=true in .env): let a phone on the same Wi-Fi load the dev server at the
// PC's private IP. allowedDevOrigins has no effect outside `next dev`. One `*` = one label.
const LAN_DEV_ORIGINS = ['192.168.*.*', '10.*.*.*', '172.*.*.*'];

// The production image only (Dockerfile sets NEXT_OUTPUT=standalone): a self-contained server
// (node apps/web/server.js) with just the files it needs. Never elsewhere: `next start`, which CI's
// Playwright run uses, refuses standalone output.
const standalone =
  process.env['NEXT_OUTPUT'] === 'standalone'
    ? {
        output: 'standalone' as const,
        // The monorepo root, so the workspace packages (@jantrik/shared) are traced too.
        outputFileTracingRoot: path.resolve(process.cwd(), '../..'),
      }
    : {};

// Development, Playwright and the perf builds: /api/* goes to the API on this machine, as Caddy
// does in production (plan C, C2; src/lib/api/rewrites.ts). Never in the production image: Caddy
// answers /api there. Computed now, so an image built with JANTRIK_API_UPSTREAM fails at once.
const rewrites = apiRewrites({
  NEXT_OUTPUT: process.env['NEXT_OUTPUT'],
  JANTRIK_API_UPSTREAM: process.env['JANTRIK_API_UPSTREAM'],
});

const nextConfig: NextConfig = {
  ...standalone,
  rewrites: async () => rewrites,
  ...(process.env['DEV_LAN'] === 'true' ? { allowedDevOrigins: LAN_DEV_ORIGINS } : {}),
  // cacheComponents is off: the root layout reads the locale cookie, and every page is per-user
  // with data fetched in the browser, so prerendered/cached components would not help.
  // The public document verification page (sprint 1 P9a, decision P9-U): the code in its address
  // is never sent on to another site, search engines do not list it, and no site may frame it.
  async headers() {
    const verify = [
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      // Never inside another site's frame (review of #56, 8): a forger's page cannot dress it up.
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
    ];
    return [
      { source: '/v', headers: verify },
      { source: '/v/:code*', headers: verify },
    ];
  },
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default withNextIntl(nextConfig);
