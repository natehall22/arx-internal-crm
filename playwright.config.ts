import { defineConfig, devices } from '@playwright/test'

/**
 * Mobile checks (e2e/mobile.spec.ts): every new/changed screen at iPhone SE, iPhone 13 and Pixel 7 (Android) sizes.
 * Runs against a local server with the harness's fake Supabase address (middleware lets /dev-harness through) and mocked /api calls.
 * npm run test:mobile            -> `next dev` (default, local)
 * PHONE_SERVER=start            -> `next start` on an existing production build (CI: .github/workflows/ci.yml "phone suite").
 *                                  The harness pages are served in a production build only with ENABLE_DEV_HARNESS=1 AND the fake
 *                                  Supabase URL (lib/dev-harness.ts); the build must have been made with that same URL, which is
 *                                  inlined into the client bundle.
 */
const FAKE_SUPABASE = 'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9 NEXT_PUBLIC_SUPABASE_ANON_KEY=harness-anon-key'
const server = process.env.PHONE_SERVER === 'start'
  ? `ENABLE_DEV_HARNESS=1 ${FAKE_SUPABASE} npx next start -p 3111`
  : `${FAKE_SUPABASE} npx next dev -p 3111`

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  // GitHub runners are slower than the local gates machine: retry a timed-out screen once there (reported as flaky),
  // the same rule scripts/gates.sh applies locally by re-running a failed gate once.
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3111', trace: 'off' },
  projects: [
    { name: 'iphone-se', use: { ...devices['iPhone SE'], viewport: { width: 375, height: 667 }, browserName: 'chromium' } },
    { name: 'iphone-13', use: { ...devices['iPhone 13'], browserName: 'chromium' } },
    { name: 'pixel-7', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: server,
    url: 'http://localhost:3111/dev-harness/needs-you',
    // CI must always test the server it started itself; locally an already-running dev server is reused.
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
