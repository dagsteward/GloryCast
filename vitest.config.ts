import { defineConfig } from 'vitest/config'

/**
 * Unit tests for the logic a broken stream depends on.
 *
 * Deliberately narrow. These cover pure functions — the FFmpeg argument
 * builder, encoder telemetry parsing, and licence entitlement — because
 * those decide whether anything reaches an audience at all, and because
 * they can be checked without a GPU, a camera or a network.
 *
 * The renderer's React pages are not covered here. Type-checking plus a
 * walk of every route in a running window currently does that job; a DOM
 * test environment would be the next step, not a replacement.
 */
export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/desktop/src/**/*.test.ts',
      'apps/backend/src/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    reporters: 'default',
  },
})
