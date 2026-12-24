import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { sitemapDocument } from '../../api/sitemap.mjs'
import { bookPaths } from '../../src/lib/book-paths.mjs'
const origin = 'https://www.arnite.me'
const read = path => readFile(new URL('../../public' + path, import.meta.url), 'utf8')
const structured = html => JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])

test('all eleven unique book editions are crawlable, accurate and canonically listed', async () => {
  const index = await read('/books.html')
  const items = structured(index).mainEntity.itemListElement.map(x => x.item)
  assert.equal(items.length, 11)
  assert.equal(new Set(items.map(x => x.sameAs)).size, 11)
  assert.deepEqual(items.map(x => new URL(x.url).pathname), bookPaths)
  const xml = sitemapDocument([])
  for (const [i, path] of bookPaths.entries()) {
    const item = items[i], page = await read(path)
    assert.ok(index.includes('href="' + path + '"'))
    assert.ok(index.includes('href="' + item.sameAs + '"'))
    assert.ok(page.includes('href="' + item.sameAs + '"'))
    assert.ok(page.includes('rel="canonical" href="' + origin + path + '"'))
    assert.match(item.sameAs, /^https:\/\/play\.google\.com\/store\/(?:books|audiobooks)\/details\/[A-Za-z0-9_%]+\?id=[A-Za-z0-9]+$/u)
    assert.equal(item.author.name, 'Arnav Agarwal')
    assert.ok(item.description.length > 80)
    if (item['@type'] === 'Audiobook') { assert.equal(item.duration,'PT1H15M'); assert.equal(item.abridged,false); assert.equal(item.numberOfPages,undefined); assert.equal(item.datePublished,undefined) }
    else assert.ok(item.numberOfPages > 0)
    assert.deepEqual(structured(page)['@graph'][0], item)
    assert.equal(xml.split('<loc>' + origin + path + '</loc>').length, 2)
    assert.ok(page.includes('href="/books.html"'))
  }
  assert.equal(new Set(items.map(x => x.description)).size, 11)
  assert.doesNotMatch(xml, /play\.google\.com|\/account|\/admin|\/signin/u)
})
