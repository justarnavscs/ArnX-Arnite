import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLISHED_BOOKS, SITE_URL } from '../src/config/site.js';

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

const catalog = {
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  '@id': `${SITE_URL}/#book-catalog`,
  name: 'Books by Arnav Agarwal',
  numberOfItems: PUBLISHED_BOOKS.length,
  itemListElement: PUBLISHED_BOOKS.map((book, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    item: {
      '@type': 'Book',
      name: book.title,
      url: book.url,
      author: { '@type': 'Person', '@id': `${SITE_URL}/#person`, name: 'Arnav Agarwal' },
    },
  })),
};
const marker = '<!-- BOOK_CATALOG_SCHEMA -->';
if (!updated.includes(marker)) throw new Error('Could not find the book catalog schema placeholder.');
const safeJson = JSON.stringify(catalog).replaceAll('<', '\\u003c');
const searchable = updated.replace(marker, `<script type="application/ld+json">${safeJson}</script>`);
await fs.writeFile(htmlPath, searchable, 'utf8');
await fs.rm(path.join(root, 'dist-server'), { recursive: true, force: true });
console.log('Prerendered portfolio HTML into dist/index.html');
