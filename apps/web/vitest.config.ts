import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests for the web's plain TypeScript (lib/): no browser, no Next.js. Playwright covers pages.
export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    // perf/ and scripts/: the size budget and the help pages' converter are plain Node.
    include: ['src/**/*.test.ts', 'perf/**/*.test.mjs', 'scripts/**/*.test.mjs'],
    maxWorkers: process.env['CI'] ? undefined : 2,
  },
});
