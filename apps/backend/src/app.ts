import type { FastifyError } from 'fastify'

import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Deps } from './deps.ts'
import type { Connecting } from './routes/auth.ts'

import { fail } from './http.ts'
import { privacyPage, termsPage } from './legal.ts'
import { demoPage } from './pages.ts'
import { registerAdminRoutes } from './routes/admin.ts'
import { awaitedIn, registerAuthRoutes } from './routes/auth.ts'
import { registerModerationRoutes } from './routes/moderation.ts'
import { registerPushRoutes } from './routes/push.ts'
import { registerThreadRoutes } from './routes/thread.ts'
import { operatorOf } from './services/settings.ts'
import { listSites } from './services/sites.ts'

const read = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined)

const ADMIN_POLICY =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

const DOCUMENT_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

export const buildApp = (deps: Deps, { logger = false }: { logger?: boolean } = {}) => {
  const { config } = deps
  const app = Fastify({
    logger,
    trustProxy: (_address, hop) => hop < 1,
    bodyLimit: 200_000,
    requestTimeout: 120_000,
    connectionTimeout: 150_000,
  })

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const status = error.statusCode ?? 500
    if (status >= 400 && status < 500) return fail(reply, status, 'invalid')

    request.log.error(error)

    return fail(reply, 500, 'server')
  })

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: 10_000 },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))))
    },
  )

  app.addContentTypeParser(
    /^image\/|^application\/octet-stream$/,
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body)
    },
  )

  app.addHook('onRequest', (request, reply, done) => {
    void reply
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'strict-origin-when-cross-origin')

    const origin = request.headers.origin
    if (origin !== undefined && request.url.startsWith('/api/')) {
      void reply.header('access-control-allow-origin', origin).header('vary', 'origin')

      if (request.method === 'OPTIONS') {
        void reply
          .header('access-control-allow-methods', 'GET, POST, PUT, DELETE')
          .header('access-control-allow-headers', 'authorization, content-type')
          .header('access-control-max-age', '600')
          .code(204)
          .send()

        return
      }
    }

    done()
  })

  app.get('/api/health', () => ({ ok: true, build: process.env.BUILD_SHA ?? 'dev' }))

  const connecting: Connecting = new Map()
  registerAuthRoutes(app, deps, connecting)
  registerThreadRoutes(app, deps, awaitedIn(connecting))
  registerPushRoutes(app, deps)
  registerModerationRoutes(app, deps)
  registerAdminRoutes(app, deps)

  app.get('/embed.js', (_request, reply) => {
    const script = read(path.join(config.embed_dist, 'embed.js'))

    return script === undefined
      ? reply.code(503).type('text/plain').send('The comment widget has not been built. Run pnpm build.')
      : reply
          .type('text/javascript; charset=utf-8')
          .header('cache-control', 'public, max-age=300')
          .header('cross-origin-resource-policy', 'cross-origin')
          .send(script)
  })

  if (existsSync(path.join(config.admin_dist, 'assets'))) {
    void app.register(fastifyStatic, {
      root: path.join(config.admin_dist, 'assets'),
      prefix: '/admin/assets/',
      maxAge: '365d',
      immutable: true,
      decorateReply: false,
    })
  }

  for (const [address, made] of [
    ['/privacy', privacyPage],
    ['/terms', termsPage],
  ] as const) {
    app.get(address, (_request, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-cache')
        .header('content-security-policy', DOCUMENT_POLICY)
        .send(made({ config, operator: operatorOf(deps) })),
    )
  }

  app.get('/', (_request, reply) => reply.redirect('/admin/'))
  app.get('/admin', (_request, reply) => reply.redirect('/admin/'))
  app.get('/admin/*', (_request, reply) => {
    const shell = read(path.join(config.admin_dist, 'index.html'))
    const guarded = reply.header('x-frame-options', 'DENY').header('content-security-policy', ADMIN_POLICY)

    return shell === undefined
      ? guarded.code(503).type('text/plain').send('The admin pages have not been built. Run pnpm build.')
      : guarded.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(shell)
  })

  if (config.dev_login) {
    app.get<{ Querystring: { site?: string } }>('/demo', (request, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .send(demoPage(request.query.site ?? listSites(deps)[0]?.id ?? 'demo')),
    )
  }

  return app
}
