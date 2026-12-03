import { defineConfig } from '@playwright/test'

// Infrastructure and offline browser checks use an explicitly named test double.
process.env.AGENT_MODE = process.env.LIVE_PI === '1' ? 'pi' : 'fixture'
// The manual Compose profile is not a test default: each scenario controls its own switches.
process.env.AUTO_DISPATCH = 'true'

const baseURL = 'http://127.0.0.1:' + (process.env.E2E_PORT || '48271')
export default defineConfig({
  testDir: './e2e',
  testMatch: process.env.LIVE_PI === '1' ? '**/*.live.spec.ts' : '**/*.spec.ts',
  testIgnore: process.env.LIVE_PI === '1' ? [] : ['**/*.live.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    viewport: { width: 1360, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/test-stack.mjs',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
