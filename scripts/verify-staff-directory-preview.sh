#!/usr/bin/env bash
set -euo pipefail
targeted="${1:-}"
if [[ "$targeted" != "denied-mfa-only" ]]; then
  npm run build
  node --test tests/server/staff-directory*.test.mjs
fi
# Synthetic-only browser tests: Playwright config replaces Supabase with local mocked fixtures.
(
  cd /tmp
  npm i --ignore-scripts @sparticuz/chromium@158.0.1
  node -e 'require("@sparticuz/chromium").default.executablePath()'
)
export LD_LIBRARY_PATH=/tmp/al2023/lib ARNITE_CHROMIUM_PATH=/tmp/chromium ARNITE_TEST_STAFF_DIRECTORY=true
if [[ "$targeted" == "denied-mfa-only" ]]; then
  npx playwright test tests/browser/staff-directory-readiness.spec.mjs -g 'unverified Co-owner'
  # Test-only artifact; not an application build nor a release candidate.
  mkdir -p dist
  printf '%s\n' '<!doctype html><title>Test-only preview</title><p>Denied-MFA fixture passed; not a deployable application.</p>' > dist/index.html
else
  npx playwright test tests/browser/staff-directory-readiness.spec.mjs
fi
