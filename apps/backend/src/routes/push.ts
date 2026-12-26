import type { PushOverview } from '@oratorium/shared'
import type { FastifyInstance } from 'fastify'

import {
  followInputSchema,
  pushChoiceSchema,
  pushDeviceSchema,
  pushTicketSchema,
} from '@oratorium/shared/schemas'

import type { Deps } from '../deps.ts'
import type { Asked } from '../services/push.ts'

import { bodyOf, fail, homeViewerOf, originOk, textOf, tokenHashOf, viewerOf } from '../http.ts'
import { MANIFEST, PUSH_SCRIPT, pushGonePage, pushPage, WORKER_SCRIPT } from '../push-page.ts'
import { accountOf, sessionLives } from '../services/accounts.ts'
import { onSite } from '../services/comments.ts'
import { followedBy, followPage, setFollowing } from '../services/follow.ts'
import { moderatedSites } from '../services/moderation.ts'
import { createPace } from '../services/pace.ts'
import {
  addDevice,
  choiceOf,
  choose,
  devicesOf,
  labelOf,
  removeDevice,
  removeHere,
  testPush,
  usableKeys,
} from '../services/push.ts'
import { siteOf } from '../services/sites.ts'
import { digestOf, mintToken } from '../tokens.ts'

const LIFETIME_MS = 15 * 60_000

const MOST_TICKETS = 5000

const TICKETS_AN_HOUR = 30

const FOLLOWS_AN_HOUR = 120

const TESTS_AN_HOUR = 10

const HOUR_MS = 3_600_000

const PAGE_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

interface Ticket extends Asked {
  at: number
}

export const registerPushRoutes = (app: FastifyInstance, deps: Deps): void => {
  const { db, config, now } = deps
  const tickets = new Map<string, Ticket>()
  const mayAsk = createPace(TICKETS_AN_HOUR, HOUR_MS)
  const mayFollow = createPace(FOLLOWS_AN_HOUR, HOUR_MS)
  const mayTest = createPace(TESTS_AN_HOUR, HOUR_MS)

  const tidy = (at: number): void => {
    for (const [key, ticket] of tickets) {
      if (ticket.at <= at - LIFETIME_MS || tickets.size >= MOST_TICKETS) tickets.delete(key)
    }
  }

  const ticketOf = (offered: string | undefined): Ticket | undefined => {
    const found = offered === undefined ? undefined : tickets.get(digestOf(offered))

    return found !== undefined &&
      found.at > now().getTime() - LIFETIME_MS &&
      sessionLives(deps, found.session_hash)
      ? found
      : undefined
  }

  const overview = (accountId: string): PushOverview => {
    const viewer = accountOf(db, accountId)

    return {
      choice: choiceOf(deps, accountId),
      owns_site: viewer !== undefined && moderatedSites(deps, { ...viewer, role: 'user' }).length > 0,
      devices: devicesOf(deps, accountId),
      follows: followedBy(deps, accountId),
    }
  }

  app.post('/api/push/tickets', (request, reply) => {
    const input = bodyOf(pushTicketSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    const row = input.site_id === null ? undefined : siteOf(db, input.site_id)
    if (input.site_id !== null && row === undefined) return fail(reply, 404, 'not_found')
    if (row !== undefined && !originOk(request, deps, row)) return fail(reply, 403, 'origin')

    const viewer = row === undefined ? homeViewerOf(request, deps) : viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')

    const at = now().getTime()
    if (!mayAsk(viewer.id, at)) return fail(reply, 429, 'rate')

    tidy(at)
    const { token: ticket, token_hash } = mintToken()
    tickets.set(token_hash, {
      account_id: viewer.id,
      site_id: row?.id ?? null,
      session_hash: tokenHashOf(request),
      language: input.language,
      at,
    })

    return reply.code(201).header('cache-control', 'no-store').send({ ticket })
  })

  app.get<{ Querystring: { ticket?: string } }>('/push', (request, reply) => {
    const offered = textOf(request.query.ticket)
    const ticket = ticketOf(offered)
    const person = ticket === undefined ? undefined : accountOf(db, ticket.account_id)
    const known = ticket !== undefined && person !== undefined && offered !== undefined

    return reply
      .code(known ? 200 : 400)
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', PAGE_POLICY)
      .send(
        known
          ? pushPage({
              ticket: offered,
              key: config.push_keys.publicKey,
              person: person.display_name,
              site_name: ticket.site_id === null ? undefined : siteOf(db, ticket.site_id)?.name,
              language: ticket.language,
            })
          : pushGonePage(),
      )
  })

  app.get('/push.js', (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-cache').send(PUSH_SCRIPT),
  )

  app.get('/push-worker.js', (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-cache').send(WORKER_SCRIPT),
  )

  app.get('/manifest.webmanifest', (_request, reply) =>
    reply
      .type('application/manifest+json')
      .header('cache-control', 'public, max-age=3600')
      .send(JSON.stringify(MANIFEST)),
  )

  app.post('/api/push/devices', async (request, reply) => {
    if (request.headers.origin !== config.origin) return fail(reply, 403, 'origin')

    const input = bodyOf(pushDeviceSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')
    if (ticketOf(input.ticket) === undefined) return fail(reply, 410, 'expired')
    if (!usableKeys(input.keys) || !(await deps.public_host(new URL(input.endpoint).hostname))) {
      return fail(reply, 400, 'invalid')
    }

    const ticket = ticketOf(input.ticket)
    const person = ticket === undefined ? undefined : accountOf(db, ticket.account_id)
    if (ticket === undefined || person === undefined || person.blocked_at !== null) {
      return fail(reply, 410, 'expired')
    }

    tickets.delete(digestOf(input.ticket))
    const { at: _at, ...asked } = ticket
    addDevice(deps, asked, input, labelOf(request.headers['user-agent'] ?? ''))

    return reply.code(204).send()
  })

  app.put<{ Params: { site: string } }>('/api/sites/:site/follow', (request, reply) => {
    const row = siteOf(db, request.params.site)
    if (row === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, row)) return fail(reply, 403, 'origin')

    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')

    const input = bodyOf(followInputSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')
    if (!onSite(deps, row, input.page_url)) return fail(reply, 400, 'page')
    if (!mayFollow(viewer.id, now().getTime())) return fail(reply, 429, 'rate')

    followPage(deps, row.id, viewer.id, input)

    return reply.code(204).send()
  })

  app.delete<{ Params: { site: string } }>('/api/sites/:site/push', (request, reply) => {
    const row = siteOf(db, request.params.site)
    if (row === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, row)) return fail(reply, 403, 'origin')

    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    removeHere(deps, viewer.id, row.id, tokenHashOf(request))

    return reply.code(204).send()
  })

  app.get('/api/push', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    return reply.header('cache-control', 'no-store').send(overview(viewer.id))
  })

  app.put('/api/push/choice', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const input = bodyOf(pushChoiceSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    choose(deps, viewer.id, input)

    return reply.send(overview(viewer.id))
  })

  app.delete<{ Params: { id: string } }>('/api/push/devices/:id', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    return removeDevice(deps, viewer.id, request.params.id)
      ? reply.send(overview(viewer.id))
      : fail(reply, 404, 'not_found')
  })

  app.delete<{ Params: { page: string } }>('/api/push/follows/:page', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (!followedBy(deps, viewer.id).some((followed) => followed.id === request.params.page)) {
      return fail(reply, 404, 'not_found')
    }

    setFollowing(deps, viewer.id, request.params.page, false)

    return reply.send(overview(viewer.id))
  })

  app.post('/api/push/test', async (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (!mayTest(viewer.id, now().getTime())) return fail(reply, 429, 'rate')

    void testPush(deps, viewer.id).catch((failure: unknown) =>
      deps.warn(`Could not send a test notice: ${String(failure)}`),
    )

    return reply.code(202).send({ ok: true })
  })
}
