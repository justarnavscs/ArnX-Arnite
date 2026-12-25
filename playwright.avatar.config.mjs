import { defineConfig, devices } from '@playwright/test'
const pilot=process.env.ARNITE_TEST_AVATAR_OWNER_PILOT==='true'
export default defineConfig({
  testDir: './tests/avatar-browser',
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: { ...devices['Desktop Chrome'], baseURL:'http://127.0.0.1:4174',
    launchOptions:{ executablePath: process.env.ARNITE_CHROMIUM_PATH || undefined } },
  webServer: { command:'vite --host 127.0.0.1 --port 4174 --strictPort', url:'http://127.0.0.1:4174',
    reuseExistingServer:false,
    env:{ VITE_SUPABASE_URL:'https://arnite-test.example', VITE_SUPABASE_PUBLISHABLE_KEY:'test-publishable-key', VITE_ARNITE_ACCOUNT_AVATARS:pilot || process.env.ARNITE_TEST_AVATAR_OFF==='true' ? 'false' : 'true', VITE_ARNITE_AVATAR_OWNER_PILOT:pilot?'true':'false', VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL:pilot?new Date(Date.now()+15*60*1000).toISOString().replace(/\.\d{3}Z$/u,'Z'):'' },
  },
})
