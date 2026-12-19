import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const serverEntry = path.join(root, 'dist-server', 'entry-server.js');
const htmlPath = path.join(distDir, 'index.html');

const [{ render }, html] = await Promise.all([
  import(pathToFileURL(serverEntry).href),
  fs.readFile(htmlPath, 'utf8'),
]);

const rendered = render();
if (!rendered || !rendered.includes('Arnav Agarwal')) {
  throw new Error('Prerender output is empty or missing the portfolio heading.');
}

const updated = html.replace('<div id="root"></div>', `<div id="root">${rendered}</div>`);
if (updated === html) {
  throw new Error('Could not find the React root in dist/index.html.');
}

await fs.writeFile(htmlPath, updated, 'utf8');
await fs.rm(path.join(root, 'dist-server'), { recursive: true, force: true });
console.log('Prerendered portfolio HTML into dist/index.html');

// Pin the fetched entry points, including the CSS and Vite modulepreload links.
// Build an exact allowlist for the offline public homepage. Never cache auth HTML.
const digest = bytes => createHash('sha384').update(bytes).digest('base64');
const assets = await fs.readdir(path.join(distDir, 'assets'));
if (assets.some(file => file.endsWith('.map'))) throw new Error('Unexpected production source map');
const vercel = JSON.parse(await fs.readFile(path.join(root, 'vercel.json'), 'utf8'));
const immutableRule = vercel.headers.find(({ headers }) => headers.some(({ key, value }) =>
  key.toLowerCase() === 'cache-control' && value === 'public, max-age=31536000, immutable'));
if (!immutableRule) throw new Error('Missing immutable cache for fingerprinted assets');
const immutablePath = new RegExp('^' + immutableRule.source + '
const hashes = new Map();
for (const file of assets) {
  const data = await fs.readFile(path.join(distDir, 'assets', file));
  hashes.set('/assets/' + file, 'sha384-' + digest(data));
}
const shell = new Set(['/', '/alpine.webp', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/notification-badge-v1.png', '/favicon-48.png']);
for (const name of ['index.html', 'auth.html', 'blog.html']) {
  const file = path.join(distDir, name);
  const source = await fs.readFile(file, 'utf8');
  const secured = source.replace(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"]+)"[^>]*>/g, (tag, url) => {
    if (!hashes.has(url)) throw new Error('Missing entry point ' + url);
    if (name === 'index.html') shell.add(url);
    return tag.replace(' ', ' integrity="' + hashes.get(url) + '" ');
  });
  if (!secured.includes('integrity="sha384-')) throw new Error('Entry integrity missing for ' + name);
  await fs.writeFile(file, secured);
}
for (const url of hashes.keys()) if (url.endsWith('.woff2') && url.includes('-latin-')) shell.add(url);
const worker = path.join(distDir, 'sw.js');
const code = await fs.readFile(worker, 'utf8');
const version = digest(code + await fs.readFile(htmlPath, 'utf8') + JSON.stringify([...hashes])).slice(0, 24);
await fs.writeFile(worker, code.replace('__BUILD_ID__', version).replace('/*__SHELL__*/ []', JSON.stringify([...shell])));

// Bind production browser connections to this project's host. The response header
// also protects fallback HTML, even where the build has no Supabase configuration.
const source = process.env.VITE_SUPABASE_URL
if (source && /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/i.test(source)) {
  const {host} = new URL(source)
  for (const name of ['index.html', 'auth.html', 'blog.html']) {
    const file = path.join(distDir, name)
    const markup = await fs.readFile(file, 'utf8')
    const ads = name === 'index.html' ? ' https://www.google.com https://*.googlesyndication.com https://*.doubleclick.net https://*.adtrafficquality.google' : ''
    const connect = "connect-src 'self' https://" + host + ' wss://' + host + ads
    await fs.writeFile(file, markup.replace('<head>', '<head>\n    <meta http-equiv="Content-Security-Policy" content="' + connect + '">'))
  }
}
);
for (const file of assets.filter(name => /\.(js|css|woff2)$/.test(name))) {
  if (!immutablePath.test('/assets/' + file)) throw new Error('Static asset lacks a versioned cache URL: ' + file);
}
for (const sensitive of ['/admin', '/signin', '/account', '/api/newsletter', '/sw.js',
  '/downloads/Arnite.apk', '/manifest.webmanifest', '/assets/runtime.json', '/assets/logo.js']) {
  if (immutablePath.test(sensitive)) throw new Error('Mutable route would be cached as immutable: ' + sensitive);
}
const hashes = new Map();
for (const file of assets) {
  const data = await fs.readFile(path.join(distDir, 'assets', file));
  hashes.set('/assets/' + file, 'sha384-' + digest(data));
}
const shell = new Set(['/', '/alpine.webp', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/notification-badge-v1.png', '/favicon-48.png']);
for (const name of ['index.html', 'auth.html', 'blog.html']) {
  const file = path.join(distDir, name);
  const source = await fs.readFile(file, 'utf8');
  const secured = source.replace(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"]+)"[^>]*>/g, (tag, url) => {
    if (!hashes.has(url)) throw new Error('Missing entry point ' + url);
    if (name === 'index.html') shell.add(url);
    return tag.replace(' ', ' integrity="' + hashes.get(url) + '" ');
  });
  if (!secured.includes('integrity="sha384-')) throw new Error('Entry integrity missing for ' + name);
  await fs.writeFile(file, secured);
}
for (const url of hashes.keys()) if (url.endsWith('.woff2') && url.includes('-latin-')) shell.add(url);
const worker = path.join(distDir, 'sw.js');
const code = await fs.readFile(worker, 'utf8');
const version = digest(code + await fs.readFile(htmlPath, 'utf8') + JSON.stringify([...hashes])).slice(0, 24);
await fs.writeFile(worker, code.replace('__BUILD_ID__', version).replace('/*__SHELL__*/ []', JSON.stringify([...shell])));

// Bind production browser connections to this project's host. The response header
// also protects fallback HTML, even where the build has no Supabase configuration.
const source = process.env.VITE_SUPABASE_URL
if (source && /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/i.test(source)) {
  const {host} = new URL(source)
  for (const name of ['index.html', 'auth.html', 'blog.html']) {
    const file = path.join(distDir, name)
    const markup = await fs.readFile(file, 'utf8')
    const ads = name === 'index.html' ? ' https://www.google.com https://*.googlesyndication.com https://*.doubleclick.net https://*.adtrafficquality.google' : ''
    const connect = "connect-src 'self' https://" + host + ' wss://' + host + ads
    await fs.writeFile(file, markup.replace('<head>', '<head>\n    <meta http-equiv="Content-Security-Policy" content="' + connect + '">'))
  }
}
