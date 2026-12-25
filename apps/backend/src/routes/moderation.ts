import type { FastifyInstance } from 'fastify'

import { commentStatuses } from '@oratorium/shared'

import type { Deps } from '../deps.ts'

import { fail, homeViewerOf, textOf } from '../http.ts'
import { listForModeration } from '../services/moderation.ts'

const statuses = [...commentStatuses, 'all'] as const

const statusOf = (value: unknown) => statuses.find((status) => status === value)

interface Query {
  site?: string
  status?: string
  q?: string
  person?: string
}

export const registerModerationRoutes = (app: FastifyInstance, deps: Deps): void => {
  app.get<{ Querystring: Query }>('/api/moderation/comments', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    return reply.header('cache-control', 'no-store').send(
      listForModeration(deps, viewer, {
        site_id: textOf(request.query.site),
        status: statusOf(request.query.status),
        q: textOf(request.query.q),
        account_id: textOf(request.query.person),
      }),
    )
  })

  app.get<{ Params: { id: string } }>('/api/moderation/comments/:id', (request, reply) => {
    const viewer = homeViewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const found = listForModeration(deps, viewer, { id: request.params.id, status: 'all' }).comments[0]

    return found === undefined ? fail(reply, 404, 'not_found') : reply.send(found)
  })
}
