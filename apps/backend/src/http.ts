import type { FastifyReply, FastifyRequest } from 'fastify'
import type { z } from 'zod'

import { timingSafeEqual } from 'node:crypto'

import type { Deps } from './deps.ts'
import type { Account, Signed } from './services/accounts.ts'
import type { SiteRow } from './services/comments.ts'

import { adminExists, signedFor } from './services/accounts.ts'
import { digestOf } from './tokens.ts'

export const fail = (reply: FastifyReply, status: number, error: string): FastifyReply =>
  reply.code(status).send({ error })

export const bodyOf = <Schema extends z.ZodType>(
  schema: Schema,
  request: FastifyRequest,
): z.output<Schema> | undefined => {
  const parsed = schema.safeParse(request.body)

  return parsed.success ? parsed.data : undefined
}

export const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

export const bearerOf = (request: FastifyRequest): string | undefined =>
  /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')?.[1]

export const tokenHashOf = (request: FastifyRequest): string => digestOf(bearerOf(request) ?? '')

const resolved = new WeakMap<FastifyRequest, Signed | undefined>()

export const signedOf = (request: FastifyRequest, deps: Deps): Signed | undefined => {
  if (!resolved.has(request)) {
    const token = bearerOf(request)
    resolved.set(request, token === undefined ? undefined : signedFor(deps, token, request.headers.origin))
  }

  return resolved.get(request)
}

export const viewerOf = (request: FastifyRequest, deps: Deps): Account | undefined =>
  signedOf(request, deps)?.account

export const sameText = (a: string, b: string): boolean =>
  timingSafeEqual(Buffer.from(digestOf(a), 'hex'), Buffer.from(digestOf(b), 'hex'))

export const setupTokenOk = (deps: Deps, offered: string | undefined): boolean =>
  offered !== undefined && !adminExists(deps.db) && sameText(offered, deps.config.setup_token)

export const adminOf = (request: FastifyRequest, deps: Deps): Account | 'setup' | undefined => {
  const signed = signedOf(request, deps)
  if (signed?.account.role === 'admin' && signed.origin === deps.config.origin) return signed.account

  return setupTokenOk(deps, textOf(request.headers['x-setup-token'])) ? 'setup' : undefined
}

export const originOk = (request: FastifyRequest, deps: Deps, row: Pick<SiteRow, 'origins'>): boolean => {
  const allowed = (origin: string | undefined): boolean =>
    origin === undefined || origin === deps.config.origin || row.origins.includes(origin)

  return allowed(request.headers.origin) && allowed(signedOf(request, deps)?.origin)
}

export const homeViewerOf = (request: FastifyRequest, deps: Deps): Account | undefined => {
  const signed = signedOf(request, deps)

  return signed?.origin === deps.config.origin ? signed.account : undefined
}
