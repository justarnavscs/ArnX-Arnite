#!/usr/bin/env bash
set -euo pipefail
npm run build
node --test tests/server/staff-directory*.test.mjs
# Synthetic-only browser tests: Playwright config replaces Supabase with local mocked fixtures.
(
  cd /tmp
  npm i --ignore-scripts @sparticuz/chromium@158.0.1
  node -e 'require("@sparticuz/chromium").default.executablePath()'
)
LD_LIBRARY_PATH=/tmp/al2023/lib ARNITE_CHROMIUM_PATH=/tmp/chromium ARNITE_TEST_STAFF_DIRECTORY=true npx playwright test tests/browser/staff-directory-readiness.spec.mjs
