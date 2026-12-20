// Rust/Tauri serves the bundled React documents on this private app origin.
export const isAndroidApp = typeof location !== 'undefined' &&
  (location.origin === 'https://tauri.localhost' || location.href.startsWith('tauri://localhost/'))
