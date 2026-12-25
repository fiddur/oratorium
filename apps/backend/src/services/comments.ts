import type { Comment, CommentStatus, Version } from '@oratorium/shared'
import type { CommentInput } from '@oratorium/shared/schemas'

import { and, eq, gt, isNull, sql } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'

import { countOf } from '../db/count.ts'
import { account, comment, commentVersion, page, site, siteOwner } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { avatarUrl } from './accounts.ts'
import { diffWords } from './diff.ts'
import { absoluteHtml, renderMarkdown } from './markdown.ts'

export type SiteRow = typeof site.$inferSelect

type CommentRow = typeof comment.$inferSelect

type VersionRow = typeof commentVersion.$inferSelect

const PER_MINUTE = 8

interface Entry {
  comment: CommentRow
  author: Account
  latest: VersionRow
  version_count: number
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

const entriesOf = (db: Database, pageId: string): Entry[] => {
  const rows = db
    .select()
    .from(comment)
    .innerJoin(account, eq(account.id, comment.account_id))
    .innerJoin(commentVersion, eq(commentVersion.comment_id, comment.id))
    .where(eq(comment.page_id, pageId))
    .orderBy(
      comment.created_at,
      sql`"comment".rowid`,
      commentVersion.created_at,
      sql`"comment_version".rowid`,
    )
    .all()
  const entries = new Map<string, Entry>()

  for (const row of rows) {
    const known = entries.get(row.comment.id)
    if (known === undefined) {
      entries.set(row.comment.id, {
        comment: row.comment,
        author: row.account,
        latest: row.comment_version,
        version_count: 1,
      })
    } else {
      known.latest = row.comment_version
      known.version_count += 1
    }
  }

  return [...entries.values()]
}

interface View {
  deps: Pick<Deps, 'config'>
  viewer: Account | undefined
  moderator: boolean
  owners: Set<string>
}

const toComment = ({ deps, viewer, owners }: View, entry: Entry): Comment => {
  const mine = viewer?.id === entry.comment.account_id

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
    edited_at: entry.version_count > 1 ? entry.latest.created_at : null,
    version_count: entry.version_count,
    mine,
  }
}

const toTombstone = (entry: Entry): Comment => ({
  id: entry.comment.id,
  parent_id: null,
  author: null,
  html: '',
  markdown: null,
  status: 'visible',
  tombstone: entry.comment.removed_at === null ? 'hidden' : 'removed',
  created_at: entry.comment.created_at,
  edited_at: null,
  version_count: 0,
  mine: false,
})

const readable = (view: View, entry: Entry): boolean =>
  entry.comment.removed_at === null &&
  (entry.comment.status === 'visible' || view.moderator || entry.comment.account_id === view.viewer?.id)

const standsIn = (entry: Entry): boolean =>
  entry.comment.removed_at !== null || entry.comment.status === 'hidden'

export const pageOf = (db: Database, siteId: string, key: string) =>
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
  const entries = entriesOf(deps.db, found.id)
  const byId = new Map(entries.map((entry) => [entry.comment.id, entry]))
  const repliesTo = new Set(
    entries.flatMap((entry) =>
      entry.comment.parent_id !== null && readable(view, entry) ? [entry.comment.parent_id] : [],
    ),
  )

  return entries.flatMap((entry) => {
    const parent = entry.comment.parent_id === null ? undefined : byId.get(entry.comment.parent_id)

    if (readable(view, entry)) {
      const shown = parent === undefined || readable(view, parent) || standsIn(parent)

      return shown ? [toComment(view, entry)] : []
    }

    return parent === undefined && standsIn(entry) && repliesTo.has(entry.comment.id)
      ? [toTombstone(entry)]
      : []
  })
}

const ensurePage = ({ db, now }: Deps, siteId: string, input: CommentInput): string => {
  const known = pageOf(db, siteId, input.page_key)
  if (known !== undefined) {
    if (known.title === '' && input.page_title !== '') {
      db.update(page).set({ title: input.page_title }).where(eq(page.id, known.id)).run()
    }

    return known.id
  }

  const id = newId()
  db.insert(page)
    .values({
      id,
      site_id: siteId,
      key: input.page_key,
      url: input.page_url,
      title: input.page_title,
      created_at: now().toISOString(),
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

export type WriteError = 'blocked' | 'rate' | 'parent' | 'missing' | 'forbidden'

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
  const row = deps.db.select().from(comment).where(eq(comment.id, id)).get()
  if (row === undefined) return undefined

  const entry = entriesOf(deps.db, row.page_id).find((candidate) => candidate.comment.id === id)

  return entry === undefined
    ? undefined
    : toComment({ deps, viewer, moderator: false, owners: ownerIds(deps.db, siteId) }, entry)
}

export const createComment = (
  deps: Deps,
  row: SiteRow,
  viewer: Account,
  input: CommentInput,
): Written | { error: WriteError } => {
  const { db, now } = deps
  if (viewer.blocked_at !== null) return { error: 'blocked' }

  const since = new Date(now().getTime() - 60_000).toISOString()
  const recent = countOf(db, comment, and(eq(comment.account_id, viewer.id), gt(comment.created_at, since)))
  if (recent >= PER_MINUTE) return { error: 'rate' }

  const pageId = ensurePage(deps, row.id, input)
  const parent =
    input.parent_id === null
      ? undefined
      : db.select().from(comment).where(eq(comment.id, input.parent_id)).get()
  if (
    input.parent_id !== null &&
    (parent === undefined || parent.page_id !== pageId || parent.removed_at !== null)
  ) {
    return { error: 'parent' }
  }

  const id = newId()
  const at = now().toISOString()

  db.transaction((tx) => {
    tx.insert(comment)
      .values({
        id,
        page_id: pageId,
        parent_id: parent === undefined ? null : (parent.parent_id ?? parent.id),
        account_id: viewer.id,
        status: firstStatus(db, row, viewer),
        created_at: at,
      })
      .run()
    tx.insert(commentVersion)
      .values({
        id: newId(),
        comment_id: id,
        markdown: input.markdown,
        html: renderMarkdown(input.markdown),
        created_at: at,
      })
      .run()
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

const latestOf = (db: Database, commentId: string): VersionRow | undefined =>
  db
    .select()
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, commentId))
    .orderBy(sql`${commentVersion.created_at} desc`, sql`rowid desc`)
    .get()

export const editComment = (
  deps: Deps,
  context: Context,
  viewer: Account,
  markdown: string,
): Comment | { error: WriteError } => {
  if (viewer.blocked_at !== null) return { error: 'blocked' }
  if (context.comment.account_id !== viewer.id || context.comment.removed_at !== null) {
    return { error: 'forbidden' }
  }

  if (latestOf(deps.db, context.comment.id)?.markdown !== markdown) {
    deps.db
      .insert(commentVersion)
      .values({
        id: newId(),
        comment_id: context.comment.id,
        markdown,
        html: renderMarkdown(markdown),
        created_at: deps.now().toISOString(),
      })
      .run()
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

  return undefined
}

export const versionsOf = (
  deps: Pick<Deps, 'db' | 'config'>,
  context: Context,
  viewer: Account | undefined,
): Version[] | undefined => {
  const open =
    context.comment.status === 'visible' ||
    context.comment.account_id === viewer?.id ||
    canModerate(deps.db, context.site.id, viewer)
  if (!open || context.comment.removed_at !== null) return undefined

  const rows = deps.db
    .select()
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, context.comment.id))
    .orderBy(commentVersion.created_at, sql`rowid`)
    .all()

  return rows.map((row, index) => ({
    id: row.id,
    created_at: row.created_at,
    html: absoluteHtml(row.html, deps.config.public_url),
    diff: index === 0 ? [] : diffWords(rows[index - 1]?.markdown ?? '', row.markdown),
  }))
}

export const setStatus = ({ db }: Pick<Deps, 'db'>, commentId: string, status: CommentStatus): void => {
  db.update(comment).set({ status }).where(eq(comment.id, commentId)).run()
}
