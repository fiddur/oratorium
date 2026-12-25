import type { CommentStatus, ModerationComment, ModerationList } from '@oratorium/shared'

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'

import { account, comment, commentVersion, page, site, siteOwner } from '../db/schema.ts'
import { avatarUrl } from './accounts.ts'
import { absoluteHtml, excerptOf } from './markdown.ts'

type Needs = Pick<Deps, 'db' | 'config'>

const LIMIT = 200

export const moderatedSites = ({ db }: Pick<Deps, 'db'>, viewer: Account): { id: string; name: string }[] => {
  if (viewer.blocked_at !== null) return []

  return viewer.role === 'admin'
    ? db.select({ id: site.id, name: site.name }).from(site).orderBy(site.name).all()
    : db
        .select({ id: site.id, name: site.name })
        .from(siteOwner)
        .innerJoin(site, eq(site.id, siteOwner.site_id))
        .where(eq(siteOwner.account_id, viewer.id))
        .orderBy(site.name)
        .all()
}

export interface Filter {
  site_id?: string | undefined
  status?: CommentStatus | 'all' | undefined
  q?: string | undefined
  id?: string | undefined
  account_id?: string | undefined
}

const versionsFor = ({ db }: Pick<Deps, 'db'>, ids: string[]) => {
  const found = new Map<
    string,
    { markdown: string; html: string; count: number; first: string; last: string }
  >()
  if (ids.length === 0) return found

  const rows = db
    .select()
    .from(commentVersion)
    .where(inArray(commentVersion.comment_id, ids))
    .orderBy(commentVersion.created_at, sql`rowid`)
    .all()

  for (const row of rows) {
    const known = found.get(row.comment_id)
    found.set(row.comment_id, {
      markdown: row.markdown,
      html: row.html,
      count: (known?.count ?? 0) + 1,
      first: known?.first ?? row.created_at,
      last: row.created_at,
    })
  }

  return found
}

export const listForModeration = (deps: Needs, viewer: Account, filter: Filter): ModerationList => {
  const { db, config } = deps
  const sites = moderatedSites(deps, viewer)
  const allowed = sites
    .map((row) => row.id)
    .filter((id) => filter.site_id === undefined || id === filter.site_id)
  if (allowed.length === 0) return { comments: [], sites, pending_count: 0 }

  const status = filter.status ?? 'pending'
  const rows = db
    .select()
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .innerJoin(site, eq(site.id, page.site_id))
    .innerJoin(account, eq(account.id, comment.account_id))
    .where(
      and(
        inArray(page.site_id, allowed),
        isNull(comment.removed_at),
        status === 'all' ? undefined : eq(comment.status, status),
        filter.id === undefined ? undefined : eq(comment.id, filter.id),
        filter.account_id === undefined ? undefined : eq(comment.account_id, filter.account_id),
      ),
    )
    .orderBy(desc(comment.created_at), sql`"comment".rowid desc`)
    .limit(filter.q === undefined ? LIMIT : LIMIT * 5)
    .all()
  const versions = versionsFor(
    deps,
    rows.map((row) => row.comment.id),
  )
  const needle = filter.q?.trim().toLowerCase() ?? ''

  const comments = rows
    .flatMap((row): ModerationComment[] => {
      const version = versions.get(row.comment.id)
      if (version === undefined) return []
      if (
        needle !== '' &&
        !`${row.account.display_name}\n${version.markdown}`.toLowerCase().includes(needle)
      ) {
        return []
      }

      return [
        {
          id: row.comment.id,
          site: { id: row.site.id, name: row.site.name },
          page: { url: row.page.url, title: row.page.title },
          parent_id: row.comment.parent_id,
          author: {
            id: row.account.id,
            name: row.account.display_name,
            avatar_url: avatarUrl(config, row.account),
            blocked: row.account.blocked_at !== null,
            email: viewer.role === 'admin' ? row.account.email : null,
          },
          html: absoluteHtml(version.html, config.public_url),
          excerpt: excerptOf(version.markdown),
          status: row.comment.status,
          removed: false,
          created_at: row.comment.created_at,
          edited_at: version.count > 1 ? version.last : null,
          version_count: version.count,
        },
      ]
    })
    .slice(0, LIMIT)

  const pending_count = db
    .select({ id: comment.id })
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .where(
      and(
        inArray(
          page.site_id,
          sites.map((row) => row.id),
        ),
        eq(comment.status, 'pending'),
        isNull(comment.removed_at),
      ),
    )
    .all().length

  return { comments, sites, pending_count }
}
