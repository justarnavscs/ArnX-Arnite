#!/usr/bin/env bash
# Exact integrated candidate verification with synthetic browser sessions only.
set -euo pipefail
npm run test:server
npm run test:newsletter
npm run build
npm run test:browser -- --reporter=dot accounts.spec.mjs account-consent.spec.mjs admin-activity.spec.mjs admin-directory.spec.mjs roles.spec.mjs coowner.spec.mjs managing-director.spec.mjs owner-authenticator.spec.mjs security-activity.spec.mjs
ARNITE_TEST_TRAFFIC_SNAPSHOT=true npm run test:browser -- --reporter=dot owner-traffic-snapshot.spec.mjs
ARNITE_TEST_DRIVE_CONNECT=true npm run test:browser -- --reporter=dot owner-authenticator.spec.mjs --grep 'Drive owner connection'
ARNITE_TEST_MD_OFF=true npm run test:browser -- --reporter=dot managing-director.spec.mjs --grep 'MD disabled build'
