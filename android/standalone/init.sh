#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
npx --no-install tauri android init --ci "$@"
npx --no-install tauri icon public/logo.png
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const file = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'
const current = readFileSync(file, 'utf8')
if (current.includes('android:allowBackup="false"')) process.exit(0)
if (!current.includes('<application\n') || current.includes('android:allowBackup=')) {
  throw new Error('Review generated Android backup policy before building.')
}
writeFileSync(file, current.replace('<application\n', '<application\n        android:allowBackup="false"\n'))
JS
