import type { Thread } from '@oratorium/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import { commentStatuses, lineOf } from '@oratorium/shared'
import {
  commentEditSchema,
  commentInputSchema,
  profileInputSchema,
  renderInputSchema,
} from '@oratorium/shared/schemas'
import { createReadStream, existsSync } from 'node:fs'
import { z } from 'zod'

import type { Deps } from '../deps.ts'
import type { Account } from '../services/accounts.ts'
import type { WriteError } from '../services/comments.ts'
import type { Awaited } from '../services/fediverse.ts'

import { bearerOf, bodyOf, fail, originOk, textOf, tokenHashOf, viewerOf } from '../http.ts'
import { accountOf, endSession, rename, toMe } from '../services/accounts.ts'
import { announce } from '../services/announce.ts'
import {
  canModerate,
  contextOf,
  createComment,
  editComment,
  removeComment,
  setStatus,
  threadOf,
  versionOf,
  versionsOf,
} from '../services/comments.ts'
import { dropLink, sharedOf, syncShare, unshare } from '../services/fediverse.ts'
import { followOf } from '../services/follow.ts'
import { avatarFile, imageFile, MAX_UPLOAD_BYTES, storeImage } from '../services/images.ts'
import { absoluteHtml, plainHtml } from '../services/markdown.ts'
import { notifyOwners } from '../services/notify.ts'
import { createAllowance, createPace } from '../services/pace.ts'
import { publicProviders } from '../services/providers.ts'
import { siteOf } from '../services/sites.ts'

const STATUS: Record<WriteError, number> = {
  blocked: 403,
  parent: 400,
  missing: 404,
  forbidden: 403,
  page: 400,
  full: 409,
}

const statusSchema = z.object({ status: z.enum(commentStatuses).exclude(['pending']) })

const RENDERS_A_MINUTE = 40

const WRITES_A_MINUTE = 8

const WRITES_A_DAY = 150

const BYTES_A_DAY = 1_000_000

const NOTICES_AN_HOUR = 20

const UPLOADS_A_MINUTE = 20

const UPLOADS_AT_ONCE = 8

const SIGN_IN: [number, string] = [401, 'sign_in']

const PICTURE_TYPE = /^image\/|^application\/octet-stream$/

const UPLOAD_STATUS = { unsupported: 415, quota: 413, rate: 429 }

const IMMUTABLE = 'public, max-age=31536000, immutable'

const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox"

export const registerThreadRoutes = (app: FastifyInstance, deps: Deps, awaited: Awaited): void => {
  const { db, config, now } = deps
  const mayRender = createPace(RENDERS_A_MINUTE)
  const mayWrite = createPace(WRITES_A_MINUTE)

  const htmlOf = async (accountId: string, markdown: string): Promise<string | undefined> => {
    const made = await deps.sandbox({ kind: 'markdown', text: markdown, account_id: accountId })

    return made.busy ? undefined : (made.value ?? plainHtml(markdown))
  }
  const mayUpload = createPace(UPLOADS_A_MINUTE)

  app.get<{ Params: { site: string }; Querystring: { page?: string } }>(
    '/api/sites/:site/thread',
    (request, reply) => {
      const row = siteOf(db, request.params.site)
      const key = lineOf(textOf(request.query.page) ?? '')
      if (row === undefined || key === '') return fail(reply, 404, 'not_found')
      if (!originOk(request, deps, row)) return fail(reply, 403, 'origin')

      const viewer = viewerOf(request, deps)
      const thread: Thread = {
        site: { id: row.id, name: row.name },
        ratings: row.ratings,
        me: viewer === undefined ? null : toMe(deps, viewer),
        can_moderate: canModerate(db, row.id, viewer),
        follow: viewer === undefined ? null : followOf(deps, row.id, key, viewer.id, tokenHashOf(request)),
        providers: publicProviders(deps),
        ...threadOf(deps, row, key, viewer),
        source_url: config.source_url,
      }

      return reply.header('cache-control', 'no-store').send(thread)
    },
  )

  app.post<{ Params: { site: string } }>('/api/sites/:site/comments', async (request, reply) => {
    const row = siteOf(db, request.params.site)
    if (row === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, row)) return fail(reply, 403, 'origin')

    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const input = bodyOf(commentInputSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')
    if (!mayWriteNow(viewer.id)) return fail(reply, 429, 'rate')

    const html = await htmlOf(viewer.id, input.markdown)
    if (html === undefined) return fail(reply, 429, 'rate')

    if (!mayStore(viewer.id, now().getTime(), html.length + input.markdown.length)) {
      return fail(reply, 429, 'rate')
    }

    const made = createComment(deps, row, viewer, input, html)
    if ('error' in made) return fail(reply, STATUS[made.error], made.error)

    void notifyOwners(deps, row, made.page_id, made.comment, () => mayNotify(row.id, now().getTime()))
    void announce(deps, made.comment.id)
    void syncShare(deps, made.comment.id)

    return reply.code(201).send(made.comment)
  })

  app.put<{ Params: { id: string } }>('/api/comments/:id', async (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const context = contextOf(db, request.params.id)
    if (context === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, context.site)) return fail(reply, 403, 'origin')

    const input = bodyOf(commentEditSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')
    if (!mayWriteNow(viewer.id)) return fail(reply, 429, 'rate')

    const html = await htmlOf(viewer.id, input.markdown)
    if (html === undefined) return fail(reply, 429, 'rate')

    const current = contextOf(db, request.params.id)
    if (current === undefined) return fail(reply, 404, 'not_found')
    if (!mayStore(viewer.id, now().getTime(), html.length + input.markdown.length)) {
      return fail(reply, 429, 'rate')
    }

    const saved = editComment(deps, current, viewer, input, html)
    if ('error' in saved) return fail(reply, STATUS[saved.error], saved.error)
    if (saved.status === 'pending' && current.comment.status === 'visible') {
      void notifyOwners(deps, current.site, current.page.id, saved, () =>
        mayNotify(current.site.id, now().getTime()),
      )
      void announce(deps, saved.id)
    }

    void syncShare(deps, saved.id)

    return reply.send(saved)
  })

  app.delete<{ Params: { id: string } }>('/api/comments/:id', (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const context = contextOf(db, request.params.id)
    if (context === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, context.site)) return fail(reply, 403, 'origin')

    const shared = sharedOf(db, context.comment.id, viewer.id)
    const failed = removeComment(deps, context, viewer)
    if (failed !== undefined) return fail(reply, STATUS[failed.error], failed.error)

    void unshare(deps, shared)

    return reply.code(204).send()
  })

  app.get<{ Params: { id: string } }>('/api/comments/:id/versions', (request, reply) => {
    const context = contextOf(db, request.params.id)
    if (context !== undefined && !originOk(request, deps, context.site)) return fail(reply, 403, 'origin')

    const versions = context === undefined ? undefined : versionsOf(deps, context, viewerOf(request, deps))

    return versions === undefined ? fail(reply, 404, 'not_found') : reply.send(versions)
  })

  app.get<{ Params: { id: string; version: string } }>(
    '/api/comments/:id/versions/:version',
    (request, reply) => {
      const context = contextOf(db, request.params.id)
      if (context !== undefined && !originOk(request, deps, context.site)) return fail(reply, 403, 'origin')

      const found =
        context === undefined
          ? undefined
          : versionOf(deps, context, viewerOf(request, deps), request.params.version)

      return found === undefined ? fail(reply, 404, 'not_found') : reply.send(found)
    },
  )

  app.post<{ Params: { id: string } }>('/api/comments/:id/status', (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    const context = contextOf(db, request.params.id)
    if (context === undefined) return fail(reply, 404, 'not_found')
    if (!originOk(request, deps, context.site)) return fail(reply, 403, 'origin')
    if (!canModerate(db, context.site.id, viewer)) return fail(reply, 403, 'forbidden')

    const input = bodyOf(statusSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    setStatus(deps, context.comment.id, input.status)
    if (input.status === 'visible') {
      void announce(deps, context.comment.id, viewer.id)
      void syncShare(deps, context.comment.id)
    }

    return reply.send({ id: context.comment.id, status: input.status })
  })

  app.post('/api/render', async (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')
    if (!mayRender(viewer.id, now().getTime())) return fail(reply, 429, 'rate')

    const input = bodyOf(renderInputSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    const html = await htmlOf(viewer.id, input.markdown)
    if (html === undefined) return fail(reply, 429, 'rate')

    return reply.send({ html: absoluteHtml(html, config.public_url) })
  })

  const mayNotify = createPace(NOTICES_AN_HOUR, 3_600_000)
  const mayWriteToday = createPace(WRITES_A_DAY, 86_400_000)
  const mayStore = createAllowance(BYTES_A_DAY, 86_400_000)

  const mayWriteNow = (accountId: string): boolean => {
    const at = now().getTime()

    return mayWrite(accountId, at) && mayWriteToday(accountId, at)
  }

  const uploading = new Set<string>()

  const uploadRefusal = (request: FastifyRequest, viewer: Account): [number, string] | undefined => {
    if (viewer.blocked_at !== null) return [403, 'blocked']
    if (!PICTURE_TYPE.test(request.headers['content-type'] ?? '')) return [415, 'unsupported']
    if (uploading.has(viewer.id) || uploading.size >= UPLOADS_AT_ONCE) return [429, 'rate']

    return mayUpload(viewer.id, now().getTime()) ? undefined : [429, 'rate']
  }

  const uploaderFirst = (request: FastifyRequest, reply: FastifyReply, done: () => void): void => {
    const viewer = viewerOf(request, deps)
    const refusal = viewer === undefined ? SIGN_IN : uploadRefusal(request, viewer)
    if (viewer === undefined || refusal !== undefined) {
      void fail(reply, ...(refusal ?? SIGN_IN))

      return
    }

    const { socket } = request.raw
    const release = (): void => {
      uploading.delete(viewer.id)
      reply.raw.off('close', release)
      socket.off('close', release)
    }

    uploading.add(viewer.id)
    reply.raw.once('close', release)
    socket.once('close', release)
    done()
  }

  app.post(
    '/api/images',
    { bodyLimit: MAX_UPLOAD_BYTES, onRequest: uploaderFirst },
    async (request, reply) => {
      const viewer = viewerOf(request, deps)
      if (viewer === undefined) return fail(reply, 401, 'sign_in')
      if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) return fail(reply, 400, 'invalid')

      const stored = await storeImage(deps, viewer.id, request.body, request.headers['content-type'] ?? '')
      if ('error' in stored) return fail(reply, UPLOAD_STATUS[stored.error], stored.error)

      return reply.code(201).send({ id: stored.id, path: `/api/images/${stored.id}` })
    },
  )

  app.get<{ Params: { id: string } }>('/api/images/:id', (request, reply) => {
    const found = imageFile(deps, request.params.id)
    if (found === undefined) return fail(reply, 404, 'not_found')

    return reply
      .type(found.content_type)
      .header('cache-control', IMMUTABLE)
      .header('cross-origin-resource-policy', 'cross-origin')
      .header('content-security-policy', SVG_POLICY)
      .send(createReadStream(found.file))
  })

  app.get<{ Params: { id: string } }>('/api/avatars/:id', (request, reply) => {
    const file = /^[a-z0-9]+$/.test(request.params.id) ? avatarFile(config, request.params.id) : undefined
    if (file === undefined || !existsSync(file)) return fail(reply, 404, 'not_found')

    return reply
      .type('image/webp')
      .header('cache-control', IMMUTABLE)
      .header('cross-origin-resource-policy', 'cross-origin')
      .send(createReadStream(file))
  })

  app.put('/api/me', (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')
    if (viewer.blocked_at !== null) return fail(reply, 403, 'blocked')

    const input = bodyOf(profileInputSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    rename(deps, viewer.id, input.display_name)
    const saved = accountOf(db, viewer.id)

    return saved === undefined ? fail(reply, 404, 'not_found') : reply.send(toMe(deps, saved))
  })

  app.delete('/api/me/fediverse', async (request, reply) => {
    const viewer = viewerOf(request, deps)
    if (viewer === undefined) return fail(reply, 401, 'sign_in')

    await dropLink(deps, viewer.id, awaited)
    const saved = accountOf(db, viewer.id)

    return saved === undefined ? fail(reply, 404, 'not_found') : reply.send(toMe(deps, saved))
  })

  app.post('/api/logout', (request, reply) => {
    const token = bearerOf(request)
    if (token !== undefined) endSession(deps, token)

    return reply.code(204).send()
  })
}
