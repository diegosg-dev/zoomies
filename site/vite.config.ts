import { defineConfig } from 'vitest/config'
import { handleWaitlistPost } from './waitlist.mjs'

function waitlistPlugin() {
  const attach = (middlewares: { use: (path: string, fn: (req: any, res: any, next: () => void) => void) => void }) => {
    middlewares.use('/api/waitlist', (req, res, next) => {
      if (req.method !== 'POST') return next()
      void handleWaitlistPost(req, res)
    })
    middlewares.use('/api/health', (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next()
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(req.method === 'HEAD' ? undefined : '{"ok":true}')
    })
  }
  return {
    name: 'zoomies-waitlist',
    configureServer: (server: { middlewares: any }) => attach(server.middlewares),
    configurePreviewServer: (server: { middlewares: any }) => attach(server.middlewares)
  }
}

export default defineConfig({
  // relative links, so the built folder works on any host and in any subfolder
  base: './',
  plugins: [waitlistPlugin()],
  build: { target: 'es2022' },
  test: { include: ['src/**/*.test.ts'], environment: 'node' }
})
