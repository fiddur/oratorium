import type { Follow, FollowedPage } from '@oratorium/shared'
import type { PageInput } from '@oratorium/shared/schemas'

import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'

import { comment, page, pageFollow, site } from '../db/schema.ts'
import { ensurePage, pageOf } from './comments.ts'
import { pushesHere } from './push.ts'

const MOST_LISTED = 200

const wroteOn = (accountId: string) =>
  sql`exists (select 1 from comment c where c.page_id = ${page.id} and c.account_id = ${accountId} and c.removed_at is null)`

const chosen = (accountId: string) =>
  and(eq(pageFollow.page_id, page.id), eq(pageFollow.account_id, accountId))

export const followersOf = (db: Database, pageId: string): { following: Set<string>; left: Set<string> } => {
  const choices = db.select().from(pageFollow).where(eq(pageFollow.page_id, pageId)).all()
  const left = new Set(choices.filter((row) => !row.following).map((row) => row.account_id))
  const writers = db
    .selectDistinct({ account_id: comment.account_id })
    .from(comment)
    .where(and(eq(comment.page_id, pageId), isNull(comment.removed_at)))
    .all()

  return {
    following: new Set(
      [...choices, ...writers].map((row) => row.account_id).filter((account_id) => !left.has(account_id)),
    ),
    left,
  }
}

export const followOf = (
  deps: Pick<Deps, 'db'>,
  siteId: string,
  pageKey: string,
  accountId: string,
  sessionHash: string,
): Follow => {
  const found = pageOf(deps.db, siteId, pageKey)

  return {
    following: found !== undefined && followersOf(deps.db, found.id).following.has(accountId),
    push_here: pushesHere(deps, accountId, siteId, sessionHash),
  }
}

export const setFollowing = (
  { db, now }: Pick<Deps, 'db' | 'now'>,
  accountId: string,
  pageId: string,
  following: boolean,
): void => {
  const changed_at = now().toISOString()

  db.insert(pageFollow)
    .values({ page_id: pageId, account_id: accountId, following, changed_at })
    .onConflictDoUpdate({
      target: [pageFollow.page_id, pageFollow.account_id],
      set: { following, changed_at },
    })
    .run()
}

export const followPage = (
  deps: Pick<Deps, 'db' | 'now'>,
  siteId: string,
  accountId: string,
  input: PageInput & { following: boolean },
): void => {
  const known = pageOf(deps.db, siteId, input.page_key)
  if (known === undefined && !input.following) return

  const pageId = known?.id ?? ensurePage(deps.db, deps.now().toISOString(), siteId, input)
  setFollowing(deps, accountId, pageId, input.following)
}

export const followedBy = ({ db }: Pick<Deps, 'db'>, accountId: string): FollowedPage[] =>
  db
    .select({ id: page.id, title: page.title, url: page.url, site_name: site.name })
    .from(page)
    .innerJoin(site, eq(site.id, page.site_id))
    .leftJoin(pageFollow, chosen(accountId))
    .where(or(eq(pageFollow.following, true), and(isNull(pageFollow.following), wroteOn(accountId))))
    .orderBy(desc(page.created_at))
    .limit(MOST_LISTED)
    .all()
