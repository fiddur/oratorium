import type { Site } from '@oratorium/shared'
import type { SiteInput } from '@oratorium/shared/schemas'

import { and, eq, inArray, isNull } from 'drizzle-orm'

import type { Database, Reader } from '../db/client.ts'
import type { Deps } from '../deps.ts'

import { isUniqueViolation } from '../db/errors.ts'
import { account, comment, page, site, siteOwner } from '../db/schema.ts'

type Needs = Pick<Deps, 'db'>

export const siteOf = (db: Database, id: string) => db.select().from(site).where(eq(site.id, id)).get()

const countsOf = (db: Database, siteId: string) => {
  const rows = db
    .select({ status: comment.status })
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .where(and(eq(page.site_id, siteId), isNull(comment.removed_at)))
    .all()

  return { comment_count: rows.length, pending_count: rows.filter((row) => row.status === 'pending').length }
}

const toSite = (db: Database, row: typeof site.$inferSelect): Site => ({
  id: row.id,
  name: row.name,
  origins: row.origins,
  moderation: row.moderation,
  notify: row.notify,
  ratings: row.ratings,
  post_tags: row.post_tags,
  post_language: row.post_language,
  owners: db
    .select({ id: account.id, name: account.display_name, email: account.email })
    .from(siteOwner)
    .innerJoin(account, eq(account.id, siteOwner.account_id))
    .where(eq(siteOwner.site_id, row.id))
    .orderBy(account.display_name)
    .all(),
  ...countsOf(db, row.id),
})

export const listSites = ({ db }: Needs): Site[] =>
  db
    .select()
    .from(site)
    .orderBy(site.name)
    .all()
    .map((row) => toSite(db, row))

const setOwners = (db: Reader, siteId: string, ownerIds: string[]): void => {
  db.delete(siteOwner).where(eq(siteOwner.site_id, siteId)).run()

  const known =
    ownerIds.length === 0
      ? []
      : db.select({ id: account.id }).from(account).where(inArray(account.id, ownerIds)).all()
  for (const owner of known) db.insert(siteOwner).values({ site_id: siteId, account_id: owner.id }).run()
}

export const createSite = (
  { db, now }: Pick<Deps, 'db' | 'now'>,
  input: SiteInput,
): Site | { error: 'taken' } => {
  try {
    db.transaction((tx) => {
      tx.insert(site)
        .values({
          id: input.id,
          name: input.name,
          origins: input.origins,
          moderation: input.moderation,
          notify: input.notify,
          ratings: input.ratings ?? false,
          post_tags: input.post_tags ?? [],
          post_language: input.post_language ?? null,
          created_at: now().toISOString(),
        })
        .run()
      setOwners(tx, input.id, input.owner_ids)
    })
  } catch (failure) {
    if (isUniqueViolation(failure)) return { error: 'taken' }
    throw failure
  }

  const made = siteOf(db, input.id)
  if (made === undefined) throw new Error('The site vanished right after it was saved.')

  return toSite(db, made)
}

export const updateSite = ({ db }: Needs, id: string, input: SiteInput): Site | undefined => {
  if (siteOf(db, id) === undefined) return undefined

  db.transaction((tx) => {
    tx.update(site)
      .set({
        name: input.name,
        origins: input.origins,
        moderation: input.moderation,
        notify: input.notify,
        ...(input.ratings === undefined ? {} : { ratings: input.ratings }),
        ...(input.post_tags === undefined ? {} : { post_tags: input.post_tags }),
        ...(input.post_language === undefined ? {} : { post_language: input.post_language }),
      })
      .where(eq(site.id, id))
      .run()
    setOwners(tx, id, input.owner_ids)
  })

  const saved = siteOf(db, id)

  return saved === undefined ? undefined : toSite(db, saved)
}

export const removeSite = ({ db }: Needs, id: string): boolean =>
  db.delete(site).where(eq(site.id, id)).run().changes > 0
