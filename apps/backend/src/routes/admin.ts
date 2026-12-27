import type { AdminMe, MailTest, ServerInfo } from '@oratorium/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import {
  blockInputSchema,
  mailInputSchema,
  operatorSchema,
  providerInputSchema,
  providerOrderSchema,
  roleInputSchema,
  siteInputSchema,
} from '@oratorium/shared/schemas'
import { sum } from 'drizzle-orm'
import { statSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

import type { Deps } from '../deps.ts'
import type { Account } from '../services/accounts.ts'

import { countOf } from '../db/count.ts'
import { image } from '../db/schema.ts'
import { adminOf, bodyOf, fail, textOf, viewerOf } from '../http.ts'
import { adminExists, toMe } from '../services/accounts.ts'
import { discover } from '../services/idp.ts'
import { moderatedSites } from '../services/moderation.ts'
import { blockPerson, listPeople, setRole, unblockPerson } from '../services/people.ts'
import {
  createProvider,
  listProviders,
  orderProviders,
  publicProviders,
  removeProvider,
  updateProvider,
} from '../services/providers.ts'
import { mailOf, mailServerOf, operatorOf, setMail, setOperator } from '../services/settings.ts'
import { createSite, listSites, removeSite, updateSite } from '../services/sites.ts'

const discoverSchema = z.object({ issuer: z.url({ protocol: /^https?$/ }).max(300) })

type Handler<Request extends FastifyRequest> = (
  request: Request,
  reply: FastifyReply,
  admin: Account | 'setup',
) => unknown

export const registerAdminRoutes = (app: FastifyInstance, deps: Deps): void => {
  const { db, config } = deps

  const guarded =
    <Request extends FastifyRequest>(handler: Handler<Request>) =>
    (request: Request, reply: FastifyReply) => {
      const admin = adminOf(request, deps)

      return admin === undefined ? fail(reply, 403, 'forbidden') : handler(request, reply, admin)
    }

  app.get('/api/admin/me', (request, reply) => {
    const viewer = viewerOf(request, deps)
    const answer: AdminMe = {
      me: viewer === undefined ? null : toMe(deps, viewer),
      owner_of: viewer === undefined || viewer.role === 'admin' ? [] : moderatedSites(deps, viewer),
      setup_open: !adminExists(db),
      dev_login: config.dev_login,
      providers: publicProviders(deps),
    }

    return reply.header('cache-control', 'no-store').send(answer)
  })

  app.get(
    '/api/admin/info',
    guarded((_request, reply) => {
      const database = path.join(config.data_dir, 'oratorium.sqlite')
      const info: ServerInfo = {
        public_url: config.public_url,
        build: process.env.BUILD_SHA ?? 'dev',
        image_count: countOf(db, image, undefined),
        image_bytes: Number(
          db
            .select({ total: sum(image.bytes) })
            .from(image)
            .get()?.total ?? 0,
        ),
        database_bytes: [database, `${database}-wal`].reduce(
          (total, file) => total + (statSync(file, { throwIfNoEntry: false })?.size ?? 0),
          0,
        ),
        source_url: config.source_url,
      }

      return reply.send(info)
    }),
  )

  app.get(
    '/api/admin/operator',
    guarded((_request, reply) => reply.send(operatorOf(deps))),
  )

  app.put(
    '/api/admin/operator',
    guarded((request, reply) => {
      const input = bodyOf(operatorSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      setOperator(deps, input)

      return reply.send(operatorOf(deps))
    }),
  )

  app.get(
    '/api/admin/mail',
    guarded((_request, reply) => reply.send(mailOf(deps))),
  )

  app.put(
    '/api/admin/mail',
    guarded((request, reply) => {
      const input = bodyOf(mailInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const saved = setMail(deps, input)

      return 'error' in saved ? fail(reply, 400, saved.error) : reply.send(saved)
    }),
  )

  app.post(
    '/api/admin/mail/test',
    guarded(async (_request, reply, admin) => {
      const server = mailServerOf(deps)
      if (server === undefined) return fail(reply, 409, 'mail_off')
      if (admin === 'setup' || admin.email === null) return fail(reply, 409, 'no_email')

      const { email } = admin
      const problem = await deps
        .send_mail(
          server,
          {
            to: [email],
            subject: 'Test from Oratorium',
            text: `Email from ${config.public_url} works. Site owners get the notices chosen for each site.`,
          },
          { hurry: true },
        )
        .then(
          () => null,
          (failure: unknown) => (failure instanceof Error ? failure.message : String(failure)),
        )
      const answer: MailTest = { sent_to: problem === null ? email : null, problem }

      return reply.send(answer)
    }),
  )

  app.get(
    '/api/admin/sites',
    guarded((_request, reply) => reply.send(listSites(deps))),
  )

  app.post(
    '/api/admin/sites',
    guarded((request, reply) => {
      const input = bodyOf(siteInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const made = createSite(deps, input)

      return 'error' in made ? fail(reply, 409, made.error) : reply.code(201).send(made)
    }),
  )

  app.put<{ Params: { id: string } }>(
    '/api/admin/sites/:id',
    guarded((request, reply) => {
      const input = bodyOf(siteInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const saved = updateSite(deps, request.params.id, input)

      return saved === undefined ? fail(reply, 404, 'not_found') : reply.send(saved)
    }),
  )

  app.delete<{ Params: { id: string } }>(
    '/api/admin/sites/:id',
    guarded((request, reply) =>
      removeSite(deps, request.params.id) ? reply.code(204).send() : fail(reply, 404, 'not_found'),
    ),
  )

  app.get(
    '/api/admin/providers',
    guarded((_request, reply) => reply.send(listProviders(deps))),
  )

  app.post(
    '/api/admin/providers',
    guarded((request, reply) => {
      const input = bodyOf(providerInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const made = createProvider(deps, input)

      return 'error' in made
        ? fail(reply, made.error === 'taken' ? 409 : 400, made.error)
        : reply.code(201).send(made)
    }),
  )

  app.put<{ Params: { id: string } }>(
    '/api/admin/providers/:id',
    guarded((request, reply) => {
      const input = bodyOf(providerInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const saved = updateProvider(deps, request.params.id, input)

      return 'error' in saved ? fail(reply, 404, saved.error) : reply.send(saved)
    }),
  )

  app.delete<{ Params: { id: string } }>(
    '/api/admin/providers/:id',
    guarded((request, reply) =>
      removeProvider(deps, request.params.id) ? reply.code(204).send() : fail(reply, 404, 'not_found'),
    ),
  )

  app.put(
    '/api/admin/providers-order',
    guarded((request, reply) => {
      const input = bodyOf(providerOrderSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      orderProviders(deps, input.ids)

      return reply.send(listProviders(deps))
    }),
  )

  app.post(
    '/api/admin/discover',
    guarded(async (request, reply) => {
      const input = bodyOf(discoverSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      return reply.send({ ok: (await discover(deps, input.issuer)) !== undefined })
    }),
  )

  app.get<{ Querystring: { q?: string } }>(
    '/api/admin/people',
    guarded((request, reply) => reply.send(listPeople(deps, textOf(request.query.q)))),
  )

  app.post<{ Params: { id: string } }>(
    '/api/admin/people/:id/block',
    guarded((request, reply) => {
      const input = bodyOf(blockInputSchema, request)
      if (input === undefined) return fail(reply, 400, 'invalid')

      const failed = blockPerson(deps, request.params.id, input)

      return failed === undefined
        ? reply.code(204).send()
        : fail(reply, failed.error === 'missing' ? 404 : 409, failed.error)
    }),
  )

  app.post<{ Params: { id: string } }>(
    '/api/admin/people/:id/unblock',
    guarded((request, reply) =>
      unblockPerson(deps, request.params.id) ? reply.code(204).send() : fail(reply, 404, 'not_found'),
    ),
  )

  app.put<{ Params: { id: string } }>(
    '/api/admin/people/:id/role',
    guarded((request, reply, admin) => {
      const input = bodyOf(roleInputSchema, request)
      if (input === undefined || admin === 'setup') return fail(reply, 400, 'invalid')

      const failed = setRole(deps, admin, request.params.id, input.role)

      return failed === undefined
        ? reply.code(204).send()
        : fail(reply, failed.error === 'missing' ? 404 : 409, failed.error)
    }),
  )
}
