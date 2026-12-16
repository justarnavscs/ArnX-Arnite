import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { isAuthPath, isBlogPath } from './src/lib/route.js'

function serveAuthPage(server) {
  server.middlewares.use((request, _response, next) => {
    const pathname = new URL(request.url, 'http://localhost').pathname.replace(/\/+$/, '')
    if (['/privacy', '/terms'].includes(pathname)) request.url = pathname + '.html'
    else if (isBlogPath(pathname)) request.url = '/blog.html'
    else if (isAuthPath(pathname)) request.url = '/auth.html'
    next()
  })
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'serve-auth-page',
      configureServer: serveAuthPage,
      configurePreviewServer: serveAuthPage,
    },
  ],
  build: {
    sourcemap: false,
    minify: true,
    rolldownOptions: { input: ['index.html', 'auth.html', 'blog.html'] },
  },
})
