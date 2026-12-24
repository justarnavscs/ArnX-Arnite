import { bookPaths } from '../src/lib/book-paths.mjs'
import { createHash } from 'node:crypto'

// No auth/settings, guides/video policy CSP, preview or unknown routes.
export const analyticsDocuments = Object.freeze(['index.html', 'blog.html', 'books.html', ...bookPaths.map(path => path.slice(1))])
export const analyticsEnabled = env =>
  env.VERCEL_ENV === 'production' && env.VITE_ARNITE_WEB_ANALYTICS_ENABLED === 'true'
export function insertPublicAnalytics(markup, name, script, env) {
  if (!analyticsEnabled(env) || !analyticsDocuments.includes(name)) return markup
  const checksum = createHash('sha384').update(script).digest('base64')
  const tag = '<script defer integrity="sha384-' + checksum + '" referrerpolicy="no-referrer" src="/analytics/reader.js"></script>'
  if (!markup.includes('</head>') || markup.includes('/analytics/reader.js')) throw new Error('Invalid analytics document ' + name)
  return markup.replace('</head>', tag + '\n</head>')
}
