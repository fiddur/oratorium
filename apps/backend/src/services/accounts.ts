import type { Me } from '@oratorium/shared'

import { NAME_UNSAFE } from '@oratorium/shared'
import { and, eq, gt, lte } from 'drizzle-orm'

import type { Config } from '../config.ts'
import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'

import { account, identity, pushDevice, session } from '../db/schema.ts'
import { digestOf, mintToken, newId } from '../tokens.ts'
import { fediverseOf } from './fediverse.ts'

export type Account = typeof account.$inferSelect

export interface Profile {
  subject: string
  name: string | null
  email: string | null
  avatar_url: string | null
}

export const avatarUrl = (config: Config, row: Pick<Account, 'id' | 'avatar_at'>): string | null =>
  row.avatar_at === null ? null : `${config.public_url}/api/avatars/${row.id}?v=${Date.parse(row.avatar_at)}`

export const toMe = ({ config, db }: Pick<Deps, 'config' | 'db'>, row: Account): Me => ({
  id: row.id,
  name: row.display_name,
  avatar_url: avatarUrl(config, row),
  role: row.role,
  blocked: row.blocked_at !== null,
  fediverse: fediverseOf(db, row.id),
})

export const accountOf = (db: Database, id: string): Account | undefined =>
  db.select().from(account).where(eq(account.id, id)).get()

export const adminExists = (db: Database): boolean =>
  db.select({ id: account.id }).from(account).where(eq(account.role, 'admin')).get() !== undefined

export const issueSession = ({ db, now, config }: Deps, accountId: string, origin: string): string => {
  const { token, token_hash } = mintToken()
  const at = now()

  db.delete(session).where(lte(session.expires_at, at.toISOString())).run()
  db.insert(session)
    .values({
      token_hash,
      account_id: accountId,
      origin,
      created_at: at.toISOString(),
      expires_at: new Date(at.getTime() + config.session_ttl_seconds * 1000).toISOString(),
    })
    .run()

  return token
}

export interface Signed {
  account: Account
  origin: string
}

export const signedFor = (
  { db, now }: Deps,
  token: string,
  origin: string | undefined,
): Signed | undefined => {
  const found = db
    .select()
    .from(session)
    .innerJoin(account, eq(account.id, session.account_id))
    .where(and(eq(session.token_hash, digestOf(token)), gt(session.expires_at, now().toISOString())))
    .get()

  if (found === undefined) return undefined
  if (origin !== undefined && origin !== found.session.origin) return undefined

  return { account: found.account, origin: found.session.origin }
}

export const sessionLives = ({ db, now }: Pick<Deps, 'db' | 'now'>, token_hash: string): boolean =>
  db
    .select({ token_hash: session.token_hash })
    .from(session)
    .where(and(eq(session.token_hash, token_hash), gt(session.expires_at, now().toISOString())))
    .get() !== undefined

export const endSession = ({ db }: Deps, token: string): void => {
  const token_hash = digestOf(token)

  db.delete(pushDevice).where(eq(pushDevice.session_hash, token_hash)).run()
  db.delete(session).where(eq(session.token_hash, token_hash)).run()
}

const UNSAFE = new RegExp(`[${NAME_UNSAFE}]+`, 'gu')

export const nameOf = (given: string | null): string => {
  const name = (given ?? '').replaceAll(UNSAFE, ' ').replaceAll(/\s+/g, ' ').trim().slice(0, 60)

  return /[\p{L}\p{N}]/u.test(name) ? name : 'Guest'
}

export const signInWith = ({ db, now }: Deps, providerId: string, profile: Profile): Account => {
  const at = now().toISOString()
  const known = db
    .select()
    .from(identity)
    .innerJoin(account, eq(account.id, identity.account_id))
    .where(and(eq(identity.provider_id, providerId), eq(identity.subject, profile.subject)))
    .get()

  if (known !== undefined) {
    const email = profile.email ?? known.account.email
    db.update(account).set({ email, last_seen_at: at }).where(eq(account.id, known.account.id)).run()

    return { ...known.account, email, last_seen_at: at }
  }

  const made: Account = {
    id: newId(),
    kind: 'local',
    remote_url: null,
    display_name: nameOf(profile.name),
    email: profile.email,
    avatar_at: null,
    role: 'user',
    blocked_at: null,
    blocked_note: null,
    created_at: at,
    last_seen_at: at,
  }

  db.transaction((tx) => {
    tx.insert(account).values(made).run()
    tx.insert(identity)
      .values({ provider_id: providerId, subject: profile.subject, account_id: made.id, created_at: at })
      .run()
  })

  return made
}

export const ownerOf = (db: Database, providerId: string, subject: string): string | undefined =>
  db
    .select({ account_id: identity.account_id })
    .from(identity)
    .where(and(eq(identity.provider_id, providerId), eq(identity.subject, subject)))
    .get()?.account_id

export const attach = (
  { db, now }: Deps,
  accountId: string,
  providerId: string,
  subject: string,
): Account | undefined => {
  const owner = ownerOf(db, providerId, subject)
  if (owner !== undefined && owner !== accountId) return undefined

  const found = accountOf(db, accountId)
  if (found === undefined || found.kind !== 'local') return undefined

  if (owner === undefined) {
    db.insert(identity)
      .values({ provider_id: providerId, subject, account_id: accountId, created_at: now().toISOString() })
      .run()
  }

  return found
}

export const rename = ({ db }: Deps, accountId: string, displayName: string): void => {
  db.update(account).set({ display_name: displayName }).where(eq(account.id, accountId)).run()
}

export const makeAdmin = ({ db }: Deps, accountId: string): void => {
  db.update(account).set({ role: 'admin' }).where(eq(account.id, accountId)).run()
}
