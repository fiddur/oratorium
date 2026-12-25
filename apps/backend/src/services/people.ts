import type { Person, Role } from '@oratorium/shared'
import type { BlockInput } from '@oratorium/shared/schemas'

import { and, count, desc, eq, isNull, ne } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'

import { countOf } from '../db/count.ts'
import { account, comment, identity, provider, siteOwner } from '../db/schema.ts'
import { accountOf, avatarUrl } from './accounts.ts'

type Needs = Pick<Deps, 'db' | 'config'>

const grouped = (rows: { account_id: string; value: string }[]): Map<string, string[]> => {
  const found = new Map<string, string[]>()
  for (const row of rows) found.set(row.account_id, [...(found.get(row.account_id) ?? []), row.value])

  return found
}

export const listPeople = ({ db, config }: Needs, q: string | undefined): Person[] => {
  const needle = q?.trim().toLowerCase() ?? ''
  const providers = grouped(
    db
      .select({ account_id: identity.account_id, value: provider.label, id: identity.provider_id })
      .from(identity)
      .leftJoin(provider, eq(provider.id, identity.provider_id))
      .all()
      .map((row) => ({ account_id: row.account_id, value: row.value ?? row.id })),
  )
  const owning = grouped(
    db.select({ account_id: siteOwner.account_id, value: siteOwner.site_id }).from(siteOwner).all(),
  )
  const counts = new Map(
    db
      .select({ account_id: comment.account_id, total: count() })
      .from(comment)
      .where(isNull(comment.removed_at))
      .groupBy(comment.account_id)
      .all()
      .map((row) => [row.account_id, row.total]),
  )

  return db
    .select()
    .from(account)
    .orderBy(desc(account.last_seen_at))
    .all()
    .filter(
      (row) =>
        needle === '' ||
        `${row.display_name}\n${row.email ?? ''}\n${row.remote_url ?? ''}`.toLowerCase().includes(needle),
    )
    .slice(0, 500)
    .map((row) => ({
      id: row.id,
      name: row.display_name,
      email: row.email,
      avatar_url: avatarUrl(config, row),
      role: row.role,
      providers: row.remote_url === null ? (providers.get(row.id) ?? []) : [row.remote_url],
      comment_count: counts.get(row.id) ?? 0,
      blocked_at: row.blocked_at,
      blocked_note: row.blocked_note,
      created_at: row.created_at,
      last_seen_at: row.last_seen_at,
      owner_of: owning.get(row.id) ?? [],
    }))
}

export type PeopleError = 'missing' | 'admin' | 'last_admin'

export const blockPerson = (
  { db, now }: Pick<Deps, 'db' | 'now'>,
  id: string,
  input: BlockInput,
): { error: PeopleError } | undefined => {
  const found = accountOf(db, id)
  if (found === undefined) return { error: 'missing' }
  if (found.role === 'admin') return { error: 'admin' }

  db.transaction((tx) => {
    tx.update(account)
      .set({ blocked_at: now().toISOString(), blocked_note: input.note === '' ? null : input.note })
      .where(eq(account.id, id))
      .run()
    if (input.hide_comments) {
      tx.update(comment)
        .set({ status: 'hidden' })
        .where(and(eq(comment.account_id, id), ne(comment.status, 'hidden')))
        .run()
    }
  })

  return undefined
}

export const unblockPerson = ({ db }: Pick<Deps, 'db'>, id: string): boolean =>
  db.update(account).set({ blocked_at: null, blocked_note: null }).where(eq(account.id, id)).run().changes > 0

export const setRole = (
  { db }: Pick<Deps, 'db'>,
  viewer: Account,
  id: string,
  role: Role,
): { error: PeopleError } | undefined => {
  const found = accountOf(db, id)
  if (found === undefined) return { error: 'missing' }
  if (role === 'user' && (found.id === viewer.id || countOf(db, account, eq(account.role, 'admin')) <= 1)) {
    return { error: 'last_admin' }
  }

  db.update(account)
    .set({ role, ...(role === 'admin' ? { blocked_at: null, blocked_note: null } : {}) })
    .where(eq(account.id, id))
    .run()

  return undefined
}
