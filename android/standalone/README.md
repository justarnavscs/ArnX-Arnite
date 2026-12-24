# Arnite standalone for Android

Arnite shares the existing React portfolio with the website. The Android app uses a Rust/Tauri shell and bundles the web assets so it can launch without hitting the site, even on first launch. The build snapshots the public CMS homepage for offline use; current homepage edits and public blog posts are fetched online from Supabase. Settings and the original coin run locally. The native app uses a branded startup background, a compact Home/Blog/Settings tab bar, and a custom connection screen with retry, instead of a vendor-branded wrapper or blank WebView error. No Median SDK or popup is included. Sign-in, account management, external links and browser alerts open in the default browser; no web account session is copied into the app. The live Vercel site and the old APK are not replaced by these build commands.

## Build a release candidate

Use Node 24, Rust 1.94 or newer, a JDK supported by the generated Android Gradle project, and the Android SDK and side-by-side NDK. Follow the official Tauri Android prerequisites for installing Rust Android targets, setting `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`, and installing platform/build-tools packages. The current generated project compiles against Android SDK 37. Select NDK r28c (`28.2.13676358`) explicitly via `NDK_HOME`; r27d produced an ARM64 library aligned only to 4 KB, while r28c produced 16 KB-aligned load segments. Do not use the r27d build as a release candidate.

1. Run `npm ci`, `npm run lint` and `npm run build`.
2. Export `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` with the existing Arnite public settings (never service credentials).
3. Run `bash android/standalone/init.sh` for initial setup. This generates Android files and launcher icons from Arnite’s existing brand artwork, and disables Android cloud backup for this app.
4. Run `npx --no-install tauri android build --apk --ci` for the universal release candidate. This runs the local-asset and public snapshot build.
5. When the original Arnite signing key is available, set `ARNITE_KEYSTORE` and `ARNITE_PASSWORD_FILE` to private files and run `bash android/standalone/sign.sh <path-to-unsigned-apk>`. It enforces the app ID, version code and original signing certificate before delivering `dist-android/release/Arnite.apk` and its checksum.

Before replacing the website's download, test the exact signed APK on Android: fresh install with airplane mode already on, original startup animation and skip/reduced motion, settings persistence, online guest blog, airplane-mode connection page and retry, browser account handoff, three-button and gesture navigation/insets, launcher icon, no recurring vendor branding, and update over 1.0.0 without uninstalling. The browser-origin smoke test (`node android/standalone/smoke.mjs`) covers bundled React content, not real-device behavior.

## Native verification before signing

Use the Android SDK's package tools to inspect the unsigned candidate. Check `me.arnite.studio`, version code 2, Android 26 or newer, no cleartext traffic or backup, and the intended ABIs. Each 64-bit library needs 16 KB ELF load-segment alignment; also check 16 KB APK ZIP alignment again after signing. See [Android's page-size compatibility guide](https://developer.android.com/guide/practices/page-sizes). A passing Chromium bundle smoke test or a compiled Rust library alone is not evidence that an APK has been assembled or that Android can install it.
