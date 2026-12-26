import type {
  Comment,
  CommentStatus,
  DiffPart,
  RatingSummary,
  Tombstone,
  Version,
  VersionInfo,
} from '@oratorium/shared'
import type { CommentEdit, CommentInput, PageInput } from '@oratorium/shared/schemas'
import type { SQL } from 'drizzle-orm'

import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import type { Database, Reader } from '../db/client.ts'
import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'

import { countOf } from '../db/count.ts'
import { account, comment, commentVersion, fediStatus, page, site, siteOwner } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { avatarUrl } from './accounts.ts'
import { diffWords } from './diff.ts'
import { linkOf, statusOf } from './fediverse.ts'
import { releaseImages } from './images.ts'
import { absoluteHtml } from './markdown.ts'

export type SiteRow = typeof site.$inferSelect

type CommentRow = typeof comment.$inferSelect

type VersionRow = typeof commentVersion.$inferSelect

export const MAX_VERSIONS = 30

const KEPT_DIFFS = 300

interface Entry {
  comment: CommentRow
  author: Account
  latest: VersionRow
  version_count: number
  public_count: number
  fediverse_url: string | null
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

const entriesWhere = (db: Database, where: SQL | undefined): Entry[] =>
  db
    .select({
      comment,
      author: account,
      latest: commentVersion,
      version_count: VERSION_COUNT,
      public_count: PUBLIC_COUNT,
      fediverse_url: fediStatus.url,
    })
    .from(comment)
    .innerJoin(account, eq(account.id, comment.account_id))
    .innerJoin(commentVersion, and(eq(commentVersion.comment_id, comment.id), LATEST))
    .leftJoin(fediStatus, eq(fediStatus.comment_id, comment.id))
    .where(where)
    .orderBy(comment.created_at, sql`"comment".rowid`)
    .all()

interface View {
  deps: Pick<Deps, 'config'>
  viewer: Account | undefined
  moderator: boolean
  owners: Set<string>
  ratings: boolean
}

const toComment = ({ deps, viewer, owners, moderator, ratings }: View, entry: Entry): Comment => {
  const mine = viewer?.id === entry.comment.account_id && entry.author.kind === 'local'
  const versions = mine || moderator ? entry.version_count : Math.max(entry.public_count, 1)

  return {
    id: entry.comment.id,
    parent_id: entry.comment.parent_id,
    author: {
      id: entry.author.id,
      name: entry.author.display_name,
      url: entry.author.remote_url,
      avatar_url: avatarUrl(deps.config, entry.author),
      owner: owners.has(entry.author.id),
    },
    html: absoluteHtml(entry.latest.html, deps.config.public_url),
    markdown: mine ? entry.latest.markdown : null,
    status: entry.comment.status,
    rating: ratings ? entry.latest.rating : null,
    fediverse_url: entry.fediverse_url,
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
  rating: null,
  fediverse_url: null,
  tombstone: stoneOf(entry),
  created_at: entry.comment.created_at,
  edited_at: null,
  version_count: 0,
  mine: false,
})

export const pageOf = (db: Reader, siteId: string, key: string) =>
  db
    .select()
    .from(page)
    .where(and(eq(page.site_id, siteId), eq(page.key, key)))
    .get()

const summaryOf = (shown: Entry[]): RatingSummary | null => {
  const latest = new Map(
    shown.flatMap((entry): [string, number][] =>
      entry.comment.status === 'visible' && entry.comment.parent_id === null && entry.latest.rating !== null
        ? [[entry.comment.account_id, entry.latest.rating]]
        : [],
    ),
  )
  if (latest.size === 0) return null

  const total = [...latest.values()].reduce((sum, rating) => sum + rating, 0)

  return { count: latest.size, average: Math.round((total / latest.size) * 10) / 10 }
}

export interface Read {
  comments: Comment[]
  rating_summary: RatingSummary | null
}

export const threadOf = (
  deps: Pick<Deps, 'db' | 'config'>,
  row: SiteRow,
  pageKey: string,
  viewer: Account | undefined,
): Read => {
  const siteId = row.id
  const found = pageOf(deps.db, siteId, pageKey)
  if (found === undefined) return { comments: [], rating_summary: null }

  const view: View = {
    deps,
    viewer,
    moderator: canModerate(deps.db, siteId, viewer),
    owners: ownerIds(deps.db, siteId),
    ratings: row.ratings,
  }
  const own =
    viewer === undefined || viewer.blocked_at !== null ? undefined : eq(comment.account_id, viewer.id)
  const shown = entriesWhere(
    deps.db,
    and(
      eq(comment.page_id, found.id),
      isNull(comment.removed_at),
      view.moderator ? undefined : or(eq(comment.status, 'visible'), own),
    ),
  )
  const have = new Set(shown.map((entry) => entry.comment.id))
  const missing = [
    ...new Set(
      shown.flatMap((entry) =>
        entry.comment.parent_id === null || have.has(entry.comment.parent_id)
          ? []
          : [entry.comment.parent_id],
      ),
    ),
  ]
  const stones = missing.length === 0 ? [] : entriesWhere(deps.db, inArray(comment.id, missing))

  const comments = [
    ...stones.map((entry) => ({ at: entry.comment.created_at, comment: toTombstone(entry) })),
    ...shown.map((entry) => ({ at: entry.comment.created_at, comment: toComment(view, entry) })),
  ]
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .map((entry) => entry.comment)

  return { comments, rating_summary: row.ratings ? summaryOf(shown) : null }
}

export const ensurePage = (db: Reader, at: string, siteId: string, input: PageInput): string => {
  const known = pageOf(db, siteId, input.page_key)
  if (known !== undefined) {
    if (countOf(db, comment, eq(comment.page_id, known.id)) === 0) {
      db.update(page).set({ url: input.page_url, title: input.page_title }).where(eq(page.id, known.id)).run()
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
      created_at: at,
    })
    .run()

  return id
}

export const trusted = (db: Database, siteId: string, accountId: string): boolean =>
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

export type WriteError = 'blocked' | 'parent' | 'missing' | 'forbidden' | 'page' | 'full'

export interface Written {
  comment: Comment
  page_id: string
}

const single = (
  deps: Pick<Deps, 'db' | 'config'>,
  row: SiteRow,
  viewer: Account,
  id: string,
): Comment | undefined => {
  const entry = entriesWhere(deps.db, eq(comment.id, id))[0]

  return entry === undefined
    ? undefined
    : toComment(
        { deps, viewer, moderator: false, owners: ownerIds(deps.db, row.id), ratings: row.ratings },
        entry,
      )
}

export const onSite = ({ config }: Pick<Deps, 'config'>, row: SiteRow, url: string): boolean => {
  const origin = new URL(url).origin

  return origin === config.origin || row.origins.includes(origin)
}

const answerable = (
  db: Database,
  row: SiteRow,
  viewer: Account,
  parent: typeof comment.$inferSelect,
): boolean =>
  parent.removed_at === null &&
  (parent.status === 'visible' || parent.account_id === viewer.id || canModerate(db, row.id, viewer))

const shareable = (db: Database, viewer: Account, parent: CommentRow | undefined): boolean =>
  linkOf(db, viewer.id) !== undefined &&
  (parent === undefined || statusOf(db, parent.parent_id ?? parent.id) !== undefined)

export const createComment = (
  deps: Deps,
  row: SiteRow,
  viewer: Account,
  input: CommentInput,
  html: string,
): Written | { error: WriteError } => {
  const { db, now } = deps
  if (viewer.blocked_at !== null) return { error: 'blocked' }
  if (!onSite(deps, row, input.page_url)) return { error: 'page' }

  const known = pageOf(db, row.id, input.page_key)
  const parent =
    input.parent_id === null
      ? undefined
      : db.select().from(comment).where(eq(comment.id, input.parent_id)).get()
  if (
    input.parent_id !== null &&
    (parent === undefined || parent.page_id !== known?.id || !answerable(db, row, viewer, parent))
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
        share: input.share && shareable(db, viewer, parent),
        created_at: at,
      })
      .run()
    tx.insert(commentVersion)
      .values({
        id: newId(),
        comment_id: id,
        markdown: input.markdown,
        html,
        rating: parent === undefined && row.ratings ? input.rating : null,
        held: status !== 'visible',
        created_at: at,
      })
      .run()

    return page_id
  })

  const made = single(deps, row, viewer, id)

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

const versionRows = (db: Database, commentId: string, everything: boolean): VersionInfo[] =>
  db
    .select({ id: commentVersion.id, created_at: commentVersion.created_at, rating: commentVersion.rating })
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

const starsFor = (context: Context, before: VersionRow | undefined, wanted: CommentEdit['rating']) =>
  wanted === undefined || context.comment.parent_id !== null || !context.site.ratings
    ? (before?.rating ?? null)
    : wanted

export const editComment = (
  deps: Deps,
  context: Context,
  viewer: Account,
  { markdown, rating }: CommentEdit,
  html: string,
): Comment | { error: WriteError } => {
  const { db } = deps
  if (viewer.blocked_at !== null) return { error: 'blocked' }
  if (context.comment.account_id !== viewer.id || context.comment.removed_at !== null) {
    return { error: 'forbidden' }
  }

  const before = latestOf(db, context.comment.id)
  const stars = starsFor(context, before, rating)

  if (before?.markdown !== markdown || before.rating !== stars) {
    if (versionRows(db, context.comment.id, true).length >= MAX_VERSIONS) return { error: 'full' }

    const again = heldAgain(db, context, viewer)

    db.transaction((tx) => {
      tx.insert(commentVersion)
        .values({
          id: newId(),
          comment_id: context.comment.id,
          markdown,
          html,
          rating: stars,
          held: again || context.comment.status !== 'visible',
          created_at: deps.now().toISOString(),
        })
        .run()
      if (again) {
        tx.update(comment).set({ status: 'pending' }).where(eq(comment.id, context.comment.id)).run()
      }
    })
  }

  return single(deps, context.site, viewer, context.comment.id) ?? { error: 'missing' }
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
      .set({ markdown: '', html: '', rating: null })
      .where(eq(commentVersion.comment_id, context.comment.id))
      .run()
    tx.delete(fediStatus).where(eq(fediStatus.comment_id, context.comment.id)).run()
  })
  releaseImages(
    deps,
    viewer.id,
    written.map((row) => row.markdown),
  )

  return undefined
}

const diffs = new Map<string, DiffPart[]>()

const diffOf = (before: VersionRow, shown: VersionRow): DiffPart[] => {
  const key = `${before.id}:${shown.id}`
  const known = diffs.get(key)
  if (known !== undefined) return known
  if (diffs.size >= KEPT_DIFFS) diffs.clear()

  const made = diffWords(before.markdown, shown.markdown)
  diffs.set(key, made)

  return made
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
    ? versionRows(db, context.comment.id, privileged).map((row) => ({
        ...row,
        rating: context.site.ratings ? row.rating : null,
      }))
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
        rating: context.site.ratings ? chosen.rating : null,
        html: absoluteHtml(chosen.html, config.public_url),
        diff: shown === undefined || before === undefined ? [] : diffOf(before, shown),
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
