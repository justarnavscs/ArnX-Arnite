import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: { executablePath: process.env.ARNITE_CHROMIUM_PATH || undefined },
  },
  webServer: {
    command: 'vite --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    env: { VITE_ARNITE_STAFF_MODERATION_ENABLED: process.env.ARNITE_TEST_STAFF_MODERATION === 'true' ? 'true' : 'false', VITE_SUPABASE_URL: 'https://arnite-test.example', VITE_SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key', VITE_ARNITE_MEMBER_MFA_ENABLED: process.env.ARNITE_TEST_ADMIN_MFA_ONLY === 'true' ? 'false' : 'true', VITE_ARNITE_ADMIN_MFA_ENABLED: process.env.ARNITE_TEST_ADMIN_MFA_ONLY === 'true' ? 'true' : 'false', VITE_ARNITE_COOWNER_ENABLED: 'true', VITE_ARNITE_STAFF_DIRECTORY_ENABLED: process.env.ARNITE_TEST_STAFF_DIRECTORY==='true'?'true':'false', VITE_ARNITE_STAFF_DIRECTORY_READINESS_PROOF_UI: process.env.ARNITE_TEST_DIRECTORY_READINESS_PROOF==='true'?'true':'false', VITE_ARNITE_OWNER_TRAFFIC_SNAPSHOT_ENABLED: process.env.ARNITE_TEST_TRAFFIC_SNAPSHOT === 'true' ? 'true' : 'false', VITE_ARNITE_DRIVE_OAUTH_UI: process.env.ARNITE_TEST_DRIVE_CONNECT === 'true' ? 'true' : 'false', VITE_ARNITE_MANAGING_DIRECTOR_ENABLED: process.env.ARNITE_TEST_MD_OFF === 'true' ? 'false' : 'true' },
  },
})
