import { defineConfig } from '@playwright/test'
import base from './playwright.config.mjs'

export default defineConfig({
  ...base,
  testDir: './tests/captcha',
  webServer: {
    ...base.webServer,
    env: { ...base.webServer.env, VITE_ARNITE_TURNSTILE_SITE_KEY: '1x00000000000000000000AA' },
  },
})
