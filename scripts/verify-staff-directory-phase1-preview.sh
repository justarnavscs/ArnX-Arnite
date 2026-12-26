#!/usr/bin/env bash
set -euo pipefail
npm run build
node --test tests/server/staff-directory-phase1-readiness.test.mjs
(cd /tmp; npm i --ignore-scripts @sparticuz/chromium@158.0.1; node -e 'require("@sparticuz/chromium").default.executablePath()')
export LD_LIBRARY_PATH=/tmp/al2023/lib ARNITE_CHROMIUM_PATH=/tmp/chromium
ARNITE_TEST_DIRECTORY_READINESS_PROOF=true npx playwright test tests/browser/staff-directory-phase1-proof.spec.mjs
ARNITE_TEST_DIRECTORY_READINESS_PROOF=false npx playwright test tests/browser/staff-directory-phase1-proof.spec.mjs -g 'default-off'
