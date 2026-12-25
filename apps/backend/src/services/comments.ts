import type { Comment, CommentStatus, Tombstone, Version, VersionInfo } from '@oratorium/shared'
import type { CommentInput } from '@oratorium/shared/schemas'
import type { SQL } from 'drizzle-orm'

import { and, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm'

import type { Database, Reader } from '../db/client.ts'
import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'

import { countOf } from '../db/count.ts'
import { account, comment, commentVersion, page, site, siteOwner } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { avatarUrl } from './accounts.ts'
import { diffWords } from './diff.ts'
import { releaseImages } from './images.ts'
import { absoluteHtml, renderMarkdown } from './markdown.ts'

export type SiteRow = typeof site.$inferSelect

type CommentRow = typeof comment.$inferSelect

type VersionRow = typeof commentVersion.$inferSelect

const PER_MINUTE = 8

const MAX_VERSIONS = 30

interface Entry {
  comment: CommentRow
  author: Account
  latest: VersionRow
  version_count: number
  public_count: number
}

export const ownerIds = (db: Database, siteId: string): Set<string> =>
  new Set(
    db
      .select({ id: siteOwner.account_id })
      .from(siteOwner)
      .where(eq(siteOwner.site_id, siteId))
      .all()
      .map((row) => row.id),
  )

export const canModerate = (db: Database, siteId: string, viewer: Account | undefined): boolean =>
  viewer !== undefined &&
  viewer.blocked_at === null &&
  (viewer.role === 'admin' || ownerIds(db, siteId).has(viewer.id))

const LATEST = sql`"comment_version".rowid = (select max(v.rowid) from comment_version v where v.comment_id = "comment".id)`

const VERSION_COUNT = sql<number>`(select count(*) from comment_version v where v.comment_id = "comment".id)`

const PUBLIC_COUNT = sql<number>`(select count(*) from comment_version v where v.comment_id = "comment".id and v.held = 0)`

const entriesWhere = (db: Database, where: SQL): Entry[] =>
  db
    .select({
      comment,
      author: account,
      latest: commentVersion,
      version_count: VERSION_COUNT,
      public_count: PUBLIC_COUNT,
    })
    .from(comment)
    .innerJoin(account, eq(account.id, comment.account_id))
    .innerJoin(commentVersion, and(eq(commentVersion.comment_id, comment.id), LATEST))
    .where(where)
    .orderBy(comment.created_at, sql`"comment".rowid`)
    .all()

interface View {
  deps: Pick<Deps, 'config'>
  viewer: Account | undefined
  moderator: boolean
  owners: Set<string>
}

const toComment = ({ deps, viewer, owners, moderator }: View, entry: Entry): Comment => {
  const mine = viewer?.id === entry.comment.account_id
  const versions = mine || moderator ? entry.version_count : Math.max(entry.public_count, 1)

  return {
    id: entry.comment.id,
    parent_id: entry.comment.parent_id,
    author: {
      id: entry.author.id,
      name: entry.author.display_name,
      avatar_url: avatarUrl(deps.config, entry.author),
      owner: owners.has(entry.author.id),
    },
    html: absoluteHtml(entry.latest.html, deps.config.public_url),
    markdown: mine ? entry.latest.markdown : null,
    status: entry.comment.status,
    tombstone: null,
    created_at: entry.comment.created_at,
    edited_at: versions > 1 ? entry.latest.created_at : null,
    version_count: versions,
    mine,
  }
}

const stoneOf = (entry: Entry): Tombstone => {
  if (entry.comment.removed_at !== null) return 'removed'

  return entry.comment.status === 'hidden' ? 'hidden' : 'held'
}

const toTombstone = (entry: Entry): Comment => ({
  id: entry.comment.id,
  parent_id: null,
  author: null,
  html: '',
  markdown: null,
  status: 'visible',
  tombstone: stoneOf(entry),
  created_at: entry.comment.created_at,
  edited_at: null,
  version_count: 0,
  mine: false,
})

const readable = (view: View, entry: Entry): boolean =>
  entry.comment.removed_at === null &&
  (entry.comment.status === 'visible' || view.moderator || entry.comment.account_id === view.viewer?.id)

export const pageOf = (db: Reader, siteId: string, key: string) =>
  db
    .select()
    .from(page)
    .where(and(eq(page.site_id, siteId), eq(page.key, key)))
    .get()

export const threadOf = (
  deps: Pick<Deps, 'db' | 'config'>,
  siteId: string,
  pageKey: string,
  viewer: Account | undefined,
): Comment[] => {
  const found = pageOf(deps.db, siteId, pageKey)
  if (found === undefined) return []

  const view: View = {
    deps,
    viewer,
    moderator: canModerate(deps.db, siteId, viewer),
    owners: ownerIds(deps.db, siteId),
  }
  const entries = entriesWhere(deps.db, eq(comment.page_id, found.id))
  const byId = new Map(entries.map((entry) => [entry.comment.id, entry]))
  const repliesTo = new Set(
    entries.flatMap((entry) =>
      entry.comment.parent_id !== null && readable(view, entry) ? [entry.comment.parent_id] : [],
    ),
  )

  return entries.flatMap((entry) => {
    const parent = entry.comment.parent_id === null ? undefined : byId.get(entry.comment.parent_id)

    if (readable(view, entry)) {
      return [toComment(view, entry)]
    }

    return parent === undefined && repliesTo.has(entry.comment.id) ? [toTombstone(entry)] : []
  })
}

const ensurePage = (db: Reader, at: string, siteId: string, input: CommentInput): string => {
  const known = pageOf(db, siteId, input.page_key)
  if (known !== undefined) return known.id

  const id = newId()
  db.insert(page)
    .values({
      id,
      site_id: siteId,
      key: input.page_key,
      url: input.page_url,
      title: input.page_title,
      created_at: at,
    })
    .run()

  return id
}

const trusted = (db: Database, siteId: string, accountId: string): boolean =>
  db
    .select({ id: comment.id })
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .where(
      and(
        eq(page.site_id, siteId),
        eq(comment.account_id, accountId),
        eq(comment.status, 'visible'),
        isNull(comment.removed_at),
      ),
    )
    .get() !== undefined

const firstStatus = (db: Database, row: SiteRow, viewer: Account): CommentStatus => {
  if (canModerate(db, row.id, viewer) || row.moderation === 'open') return 'visible'
  if (row.moderation === 'all') return 'pending'

  return trusted(db, row.id, viewer.id) ? 'visible' : 'pending'
}

export type WriteError = 'blocked' | 'rate' | 'parent' | 'missing' | 'forbidden' | 'page' | 'full'

export interface Written {
  comment: Comment
  page_id: string
}

const single = (
  deps: Pick<Deps, 'db' | 'config'>,
  siteId: string,
  viewer: Account,
  id: string,
): Comment | undefined => {
  const entry = entriesWhere(deps.db, eq(comment.id, id))[0]

  return entry === undefined
    ? undefined
    : toComment({ deps, viewer, moderator: false, owners: ownerIds(deps.db, siteId) }, entry)
}

const tooFast = ({ db, now }: Pick<Deps, 'db' | 'now'>, accountId: string): boolean => {
  const since = new Date(now().getTime() - 60_000).toISOString()
  const recent = db
    .select({ total: count() })
    .from(commentVersion)
    .innerJoin(comment, eq(comment.id, commentVersion.comment_id))
    .where(and(eq(comment.account_id, accountId), gt(commentVersion.created_at, since)))
    .get()

  return (recent?.total ?? 0) >= PER_MINUTE
}

const onSite = ({ config }: Pick<Deps, 'config'>, row: SiteRow, url: string): boolean => {
  const origin = new URL(url).origin

  return origin === config.origin || row.origins.includes(origin)
}

export const createComment = (
  deps: Deps,
  row: SiteRow,
  viewer: Account,
  input: CommentInput,
): Written | { error: WriteError } => {
  const { db, now } = deps
  if (viewer.blocked_at !== null) return { error: 'blocked' }
  if (!onSite(deps, row, input.page_url)) return { error: 'page' }
  if (tooFast(deps, viewer.id)) return { error: 'rate' }

  const known = pageOf(db, row.id, input.page_key)
  const parent =
    input.parent_id === null
      ? undefined
      : db.select().from(comment).where(eq(comment.id, input.parent_id)).get()
  if (
    input.parent_id !== null &&
    (parent === undefined || parent.page_id !== known?.id || parent.removed_at !== null)
  ) {
    return { error: 'parent' }
  }

  const id = newId()
  const at = now().toISOString()
  const status = firstStatus(db, row, viewer)

  const pageId = db.transaction((tx) => {
    const page_id = ensurePage(tx, at, row.id, input)
    tx.insert(comment)
      .values({
        id,
        page_id,
        parent_id: parent === undefined ? null : (parent.parent_id ?? parent.id),
        account_id: viewer.id,
        status,
        created_at: at,
      })
      .run()
    tx.insert(commentVersion)
      .values({
        id: newId(),
        comment_id: id,
        markdown: input.markdown,
        html: renderMarkdown(input.markdown),
        held: status !== 'visible',
        created_at: at,
      })
      .run()

    return page_id
  })

  const made = single(deps, row.id, viewer, id)

  return made === undefined ? { error: 'missing' } : { comment: made, page_id: pageId }
}

export interface Context {
  comment: CommentRow
  page: typeof page.$inferSelect
  site: SiteRow
}

export const contextOf = (db: Database, commentId: string): Context | undefined =>
  db
    .select()
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .innerJoin(site, eq(site.id, page.site_id))
    .where(eq(comment.id, commentId))
    .get()

const latestOf = (db: Reader, commentId: string): VersionRow | undefined =>
  db
    .select()
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, commentId))
    .orderBy(sql`${commentVersion.created_at} desc`, sql`rowid desc`)
    .get()

const versionRows = (
  db: Database,
  commentId: string,
  everything: boolean,
): { id: string; created_at: string }[] =>
  db
    .select({ id: commentVersion.id, created_at: commentVersion.created_at })
    .from(commentVersion)
    .where(
      and(eq(commentVersion.comment_id, commentId), everything ? undefined : eq(commentVersion.held, false)),
    )
    .orderBy(commentVersion.created_at, sql`rowid`)
    .all()

const heldAgain = (db: Database, context: Context, viewer: Account): boolean =>
  context.comment.status === 'visible' &&
  context.site.moderation === 'all' &&
  !canModerate(db, context.site.id, viewer)

export const editComment = (
  deps: Deps,
  context: Context,
  viewer: Account,
  markdown: string,
): Comment | { error: WriteError } => {
  const { db } = deps
  if (viewer.blocked_at !== null) return { error: 'blocked' }
  if (context.comment.account_id !== viewer.id || context.comment.removed_at !== null) {
    return { error: 'forbidden' }
  }

  if (latestOf(db, context.comment.id)?.markdown !== markdown) {
    if (tooFast(deps, viewer.id)) return { error: 'rate' }
    if (versionRows(db, context.comment.id, true).length >= MAX_VERSIONS) return { error: 'full' }

    const again = heldAgain(db, context, viewer)

    db.transaction((tx) => {
      tx.insert(commentVersion)
        .values({
          id: newId(),
          comment_id: context.comment.id,
          markdown,
          html: renderMarkdown(markdown),
          held: again || context.comment.status !== 'visible',
          created_at: deps.now().toISOString(),
        })
        .run()
      if (again) {
        tx.update(comment).set({ status: 'pending' }).where(eq(comment.id, context.comment.id)).run()
      }
    })
  }

  return single(deps, context.site.id, viewer, context.comment.id) ?? { error: 'missing' }
}

export const removeComment = (
  deps: Deps,
  context: Context,
  viewer: Account,
): { error: WriteError } | undefined => {
  if (context.comment.account_id !== viewer.id || context.comment.removed_at !== null) {
    return { error: 'forbidden' }
  }

  const { db } = deps
  const replies = countOf(db, comment, eq(comment.parent_id, context.comment.id))
  const written = db
    .select({ markdown: commentVersion.markdown })
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, context.comment.id))
    .all()

  db.transaction((tx) => {
    if (replies === 0) {
      tx.delete(comment).where(eq(comment.id, context.comment.id)).run()

      return
    }

    tx.update(comment)
      .set({ removed_at: deps.now().toISOString() })
      .where(eq(comment.id, context.comment.id))
      .run()
    tx.update(commentVersion)
      .set({ markdown: '', html: '' })
      .where(eq(commentVersion.comment_id, context.comment.id))
      .run()
  })
  releaseImages(
    deps,
    viewer.id,
    written.map((row) => row.markdown),
  )

  return undefined
}

const historyOpen = (context: Context, viewer: Account | undefined, privileged: boolean): boolean =>
  context.comment.removed_at === null && (context.comment.status === 'visible' || privileged)

const seesAll = (db: Database, context: Context, viewer: Account | undefined): boolean =>
  context.comment.account_id === viewer?.id || canModerate(db, context.site.id, viewer)

export const versionsOf = (
  { db }: Pick<Deps, 'db'>,
  context: Context,
  viewer: Account | undefined,
): VersionInfo[] | undefined => {
  const privileged = seesAll(db, context, viewer)

  return historyOpen(context, viewer, privileged)
    ? versionRows(db, context.comment.id, privileged)
    : undefined
}

export const versionOf = (
  { db, config }: Pick<Deps, 'db' | 'config'>,
  context: Context,
  viewer: Account | undefined,
  versionId: string,
): Version | undefined => {
  const privileged = seesAll(db, context, viewer)
  if (!historyOpen(context, viewer, privileged)) return undefined

  const rows = versionRows(db, context.comment.id, privileged)
  const index = rows.findIndex((row) => row.id === versionId)
  if (index === -1) return undefined

  const [before, shown] = db
    .select()
    .from(commentVersion)
    .where(inArray(commentVersion.id, [rows[index - 1]?.id ?? '', versionId]))
    .orderBy(commentVersion.created_at, sql`rowid`)
    .all()
  const chosen = shown ?? before

  return chosen === undefined
    ? undefined
    : {
        id: chosen.id,
        created_at: chosen.created_at,
        html: absoluteHtml(chosen.html, config.public_url),
        diff: shown === undefined || before === undefined ? [] : diffWords(before.markdown, shown.markdown),
      }
}

export const setStatus = ({ db }: Pick<Deps, 'db'>, commentId: string, status: CommentStatus): void => {
  db.transaction((tx) => {
    tx.update(comment).set({ status }).where(eq(comment.id, commentId)).run()
    if (status !== 'visible') return

    const latest = latestOf(tx, commentId)
    if (latest !== undefined) {
      tx.update(commentVersion).set({ held: false }).where(eq(commentVersion.id, latest.id)).run()
    }
  })
}
