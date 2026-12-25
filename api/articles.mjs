import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crawlableCoverPath, escapeMarkup as encode } from '../src/lib/published-media.mjs'

const origin = 'https://www.arnite.me'
const blog = origin + '/blog'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const ld = object => JSON.stringify(object).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
const publisher = { '@type':'Organization', name:'The Studio ArnX', url:origin + '/' }

// Convert stored editor formatting to plain paragraphs before HTML encoding.
// No user-supplied tags, attributes or links enter the server-rendered page.
function paragraphs(html) {
  const text = String(html ?? '').replace(/<\/(?:p|h2|h3|li|pre|blockquote)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^<>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, key) =>
      ({ amp:'&', lt:'<', gt:'>', quot:'"', '#39':"'", nbsp:' ' })[key])
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean).map(line => '<p>' + encode(line) + '</p>').join('')
}

export function renderBlog(template, posts, id, storageOrigin) {
  const post = id ? posts[0] : null
  const url = post ? blog + '/' + post.id : blog
  const heading = post?.title || 'The Studio ArnX blog'
  const title = post ? heading + ' | The Studio ArnX' : 'The Studio ArnX blog | Arnav Agarwal'
  const description = post?.summary || 'Read articles on technology, software and small business tools from The Studio ArnX, the independent studio of Arnav Agarwal in Ranchi, India.'
  const coverPath = crawlableCoverPath(post?.id, post?.cover_url, storageOrigin)
  const cover = coverPath ? origin + coverPath : ''
  const alt = typeof post?.cover_alt === 'string' ? post.cover_alt.trim().slice(0, 400) : ''
  const image = cover || origin + '/logo.png'
  const schema = {
    '@context':'https://schema.org', '@type':post ? 'BlogPosting' : 'Blog',
    '@id':url + (post ? '#article' : '#blog'), url, name:heading, description, publisher, inLanguage:'en-IN',
    isPartOf:{ '@id':post ? blog + '#blog' : origin + '/#website' },
    ...(post ? { headline:heading, mainEntityOfPage:url, datePublished:post.created_at, author:publisher, ...(cover ? { image:[cover] } : {}) } :
      { blogPost:posts.map(entry => ({ '@type':'BlogPosting', url:blog + '/' + entry.id, headline:entry.title, datePublished:entry.created_at })) }),
  }
  const head = [
    '<title>' + encode(title) + '</title>',
    '<link rel="canonical" href="' + url + '">',
    '<meta name="description" content="' + encode(description) + '">',
    '<meta name="robots" content="index, follow, max-image-preview:large">',
    '<meta property="og:site_name" content="The Studio ArnX">',
    '<meta property="og:locale" content="en_IN">',
    '<meta property="og:type" content="' + (post ? 'article' : 'website') + '">',
    '<meta property="og:url" content="' + url + '">',
    '<meta name="twitter:card" content="' + (cover ? 'summary_large_image' : 'summary') + '">',
    ...(cover && alt ? ['<meta property="og:image:alt" content="' + encode(alt) + '">',
      '<meta name="twitter:image:alt" content="' + encode(alt) + '">'] : []),
    ...Object.entries({ title, description, image }).flatMap(([name, value]) => [
      '<meta property="og:' + name + '" content="' + encode(value) + '">',
      '<meta name="twitter:' + name + '" content="' + encode(value) + '">',
    ]),
    '<script type="application/ld+json">' + ld(schema) + '</script>',
  ].join('\n')
  const coverImage = cover ? '<img src="' + encode(cover) + '" alt="' + encode(alt) + '" referrerpolicy="no-referrer" decoding="async" style="display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover;border-radius:.75rem;margin-block:1rem">' : ''
  const content = post
    ? '<article><h1>' + encode(heading) + '</h1><p>' + encode(description) + '</p>' + coverImage + paragraphs(post.body_html) + '</article>'
    : '<h1>' + encode(heading) + '</h1>' + posts.map(entry =>
      '<article><h2><a href="/blog/' + entry.id + '">' + encode(entry.title) + '</a></h2><p>' + encode(entry.summary) + '</p></article>').join('')
  const reading = '<main id="public-reading" class="arnite-article" style="max-width:48rem;margin:auto;padding:2rem;overflow-wrap:anywhere"><nav><a href="/">Arnav Agarwal</a> · <a href="/blog">Blog</a></nav>' + content + '</main>'
  return template.replace(/<title>[^<]*<\/title>/, () => head)
    .replace('<div id="root"></div>', () => '<!--arnite-public-reading:v1-->' + reading + '<!--/arnite-public-reading:v1--><div id="root"></div>')
}

async function fetchPosts(env, request, id) {
  const source = new URL(env.VITE_SUPABASE_URL)
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/$/.test(source.href) || !key?.startsWith('sb_publishable_')) throw new Error('Missing public configuration')
  const rest = new URL('/rest/v1/arnite_posts', source)
  rest.searchParams.set('select','id,title,summary,created_at,published' + (id ? ',body_html,cover_url,cover_alt' : ''))
  rest.searchParams.set('published','eq.true')
  rest.searchParams.set('order','created_at.desc,id.asc')
  rest.searchParams.set('limit', id ? '1' : '100')
  if (id) rest.searchParams.set('id','eq.' + id)
  const response = await request(rest, { headers:{ apikey:key }, credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(4000) })
  if (!response.ok) throw new Error('Blog unavailable')
  const rows = await response.json()
  if (!Array.isArray(rows)) throw new Error('Invalid response')
  return rows.filter(row => row?.published === true && typeof row.id === 'string' && uuid.test(row.id) && (!id || row.id === id))
}

function outage(id) {
  // A first-time visitor has no previous reading copy. Never render the app
  // shell or stale editorial data on an upstream failure. Only static links
  // remain available; a valid, normalized article ID may be retried.
  const retry = id ? '/blog/' + id : '/blog'
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Blog temporarily unavailable | Arnite</title><style>html{color-scheme:light dark}body{margin:0;font:1rem/1.65 system-ui}' +
    'main{max-width:42rem;margin:clamp(2rem,10vh,6rem) auto;padding:0 1.25rem}nav{display:flex;flex-wrap:wrap;gap:.75rem}' +
    'a{display:inline-flex;align-items:center;min-height:44px;color:LinkText}a:focus-visible{outline:2px solid currentColor;outline-offset:3px}</style></head>' +
    '<body><main><h1>Blog temporarily unavailable</h1><p role="status">We couldn’t load current articles. ' +
    'Please try again shortly. For now, the public homepage and books remain available.</p><nav aria-label="Public pages">' +
    '<a href="' + retry + '">Try again</a><a href="/">Home</a><a href="/books.html">Books</a></nav></main></body></html>'
}

function failure(status) {
  const title = status === 404 ? 'Article unavailable' : 'Blog temporarily unavailable'
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title +
    ' | Arnite</title></head><body><h1>' + title + '</h1><a href="/blog">Back to the blog</a> · <a href="/">Home</a></body></html>'
}

export function articleHandler({ env = process.env, request = fetch,
  shell = () => readFile(join(process.cwd(), 'dist', 'blog.html'), 'utf8') } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (!['GET','HEAD'].includes(req.method)) {
      res.setHeader('Allow','GET, HEAD')
      return res.status(405).end()
    }
    res.setHeader('Content-Type','text/html; charset=utf-8')
    const send = (status, html) => {
      if (status === 404) res.setHeader('X-Robots-Tag','noindex')
      if (status === 503) {
        res.setHeader('Retry-After','60')
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
      }
      return req.method === 'HEAD' ? res.status(status).end() : res.status(status).send(html)
    }
    const path = new URL(req.url, origin).pathname.replace(/\/+$/, '')
    const raw = path === '/blog' ? undefined : path.startsWith('/blog/') ? path.slice(6) : req.query?.id
    if (raw !== undefined && (typeof raw !== 'string' || !uuid.test(raw))) return send(404, failure(404))
    const id = raw?.toLowerCase()
    let template
    try {
      template = await shell()
      const posts = await fetchPosts(env, request, id)
      if (id && !posts.length) return send(404, failure(404))
      const html = renderBlog(template, posts, id, new URL(env.VITE_SUPABASE_URL).origin)
      // Only this anonymous, publication-filtered projection may be saved by the worker.
      res.setHeader('X-Arnite-Public-Reading', 'v1')
      return send(200, html)
    } catch {
      return send(503, outage(id))
    }
  }
}

export default articleHandler()
