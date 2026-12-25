import type { Fediverse } from '@oratorium/shared'

import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'
import type { Actor, Posted, Sent } from './mastodon.ts'

import { comment, commentVersion, fediApp, fediLink, fediStatus, page, site } from '../db/schema.ts'
import { appAlive, deleteStatus, editStatus, postStatus, registerApp, revoke } from './mastodon.ts'

type Needs = Pick<Deps, 'db' | 'config' | 'now' | 'fetch' | 'public_host' | 'warn' | 'wait'>

export type AppRow = typeof fediApp.$inferSelect

export type LinkRow = typeof fediLink.$inferSelect

export type StatusRow = typeof fediStatus.$inferSelect

const READ_CHARS = 4000

const MOST_CHARS = 1000

const LINK_CHARS = 23

const RETRY_MS = [3000, 15_000]

const FIRST_CHECK_MS = 2 * 60_000

const CHECK_APP_MS = 6 * 3_600_000

const RESUME_MS = 3_600_000

const RESUMED_AT_A_TIME = 10

export const appOf = (db: Database, host: string, redirect_uri: string): AppRow | undefined =>
  db
    .select()
    .from(fediApp)
    .where(and(eq(fediApp.host, host), eq(fediApp.redirect_uri, redirect_uri)))
    .get()

const stillThere = async (deps: Needs, app: AppRow): Promise<boolean> => {
  const at = deps.now()
  if (at.getTime() - Date.parse(app.checked_at) < CHECK_APP_MS) return true

  const alive = await appAlive(deps, app.host, app)
  if (alive === true) {
    deps.db
      .update(fediApp)
      .set({ checked_at: at.toISOString() })
      .where(and(eq(fediApp.host, app.host), eq(fediApp.redirect_uri, app.redirect_uri)))
      .run()
  }

  return alive !== false
}

export const appFor = async (
  deps: Needs,
  host: string,
  redirect_uri: string,
): Promise<AppRow | undefined> => {
  const known = appOf(deps.db, host, redirect_uri)
  if (known !== undefined && (await stillThere(deps, known))) return known

  const made = await registerApp(deps, host, redirect_uri)
  if (made === undefined) return undefined

  await appAlive(deps, host, made)
  const at = deps.now().toISOString()
  deps.db
    .insert(fediApp)
    .values({ host, redirect_uri, ...made, checked_at: at, created_at: at })
    .onConflictDoUpdate({ target: [fediApp.host, fediApp.redirect_uri], set: { ...made, checked_at: at } })
    .run()

  return appOf(deps.db, host, redirect_uri)
}

export const linkOf = (db: Database, accountId: string): LinkRow | undefined =>
  db.select().from(fediLink).where(eq(fediLink.account_id, accountId)).get()

export const fediverseOf = (db: Database, accountId: string): Fediverse | null => {
  const link = linkOf(db, accountId)

  return link === undefined ? null : { handle: link.handle, url: link.profile_url }
}

export type Awaited = (host: string, token: string) => boolean

export const handBack = async (deps: Needs, host: string, token: string, awaited: Awaited): Promise<void> => {
  if (awaited(host, token)) return

  const used = deps.db
    .select({ account_id: fediLink.account_id })
    .from(fediLink)
    .where(and(eq(fediLink.host, host), eq(fediLink.access_token, token)))
    .get()
  if (used !== undefined) return

  for (const app of deps.db.select().from(fediApp).where(eq(fediApp.host, host)).all()) {
    await revoke(deps, host, app, token)
  }
}

export const saveLink = (
  deps: Needs,
  accountId: string,
  app: AppRow,
  actor: Actor,
  token: string,
  handle: string,
  awaited: Awaited,
): void => {
  const { db, now } = deps
  const before = linkOf(db, accountId)
  const values = {
    host: app.host,
    handle: handle.slice(0, 320),
    profile_url: actor.url,
    access_token: token,
    max_characters: app.max_characters,
    created_at: now().toISOString(),
  }

  db.insert(fediLink)
    .values({ account_id: accountId, ...values })
    .onConflictDoUpdate({ target: fediLink.account_id, set: values })
    .run()
  if (before !== undefined) void handBack(deps, before.host, before.access_token, awaited)
}

export const dropLink = async (deps: Needs, accountId: string, awaited: Awaited): Promise<void> => {
  const link = linkOf(deps.db, accountId)
  if (link === undefined) return

  deps.db.delete(fediLink).where(eq(fediLink.account_id, accountId)).run()

  await handBack(deps, link.host, link.access_token, awaited)
}

export const statusOf = (db: Database, commentId: string): StatusRow | undefined =>
  db.select().from(fediStatus).where(eq(fediStatus.comment_id, commentId)).get()

export const plainOf = (markdown: string): string =>
  markdown
    .slice(0, READ_CHARS)
    .replaceAll(/!\[[^\][]*\]\([^()]*\)/g, '')
    .replaceAll(/\[([^\][]*)\]\(([^()\s]*)(?:\s[^()]*)?\)/g, '$1 $2')
    .replaceAll(/^[ \t]*(#{1,6}(?=[ \t]|$)|>+)[ \t]?/gm, '')
    .replaceAll(/\*\*|__|~~|`/g, '')
    .replaceAll(
      /(@[\w.-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8})|@(?=\w)/g,
      (_whole, handle: string | undefined) => handle ?? '@\u200b',
    )
    .replaceAll(/[ \t]+\n/g, '\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim()

const cut = (text: string, most: number): string => {
  if (text.length <= most) return text

  const kept = text.slice(0, Math.max(most - 1, 0))
  const stop = kept.lastIndexOf(' ')

  return `${(stop > most / 2 ? kept.slice(0, stop) : kept).trimEnd()}…`
}

export interface Told {
  markdown: string
  rating: number | null
  page_url: string
  mention: string | undefined
  tags: string[]
  max_characters: number
}

const TAGGED = /(?<![\p{L}\p{M}\p{N}_&/])#([\p{L}\p{M}\p{N}_]+)/gu

const plainly = (tag: string): string => tag.normalize('NFKC').toLowerCase()

const missingFrom = (text: string, tags: string[]): string[] => {
  const written = new Set([...text.matchAll(TAGGED)].map((match) => plainly(match[1] ?? '')))

  return tags.filter((tag) => !written.has(plainly(tag)))
}

export const statusText = ({ markdown, rating, page_url, mention, tags, max_characters }: Told): string => {
  const head = [
    mention === undefined ? '' : `@${mention}`,
    rating === null ? '' : `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}`,
  ].filter((part) => part !== '')
  const most = Math.min(max_characters, MOST_CHARS)
  const all = tags.map((tag) => `#${tag}`).join(' ')
  const room = all.length + 2 > most / 2 ? 0 : all.length + 2
  const taken = head.reduce((sum, part) => sum + part.length + 2, LINK_CHARS + 2 + room)
  const body = cut(plainOf(markdown), most - taken - 40)
  const foot =
    room === 0
      ? ''
      : missingFrom(body, tags)
          .map((tag) => `#${tag}`)
          .join(' ')

  return [...head, body, page_url, foot].filter((part) => part !== '').join('\n\n')
}

const due = (db: Database, commentId: string) =>
  db
    .select({
      comment,
      page_url: page.url,
      markdown: commentVersion.markdown,
      rating: commentVersion.rating,
      ratings: site.ratings,
      tags: site.post_tags,
      language: site.post_language,
    })
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .innerJoin(site, eq(site.id, page.site_id))
    .innerJoin(
      commentVersion,
      and(
        eq(commentVersion.comment_id, comment.id),
        sql`"comment_version".rowid = (select max(v.rowid) from comment_version v where v.comment_id = "comment".id)`,
      ),
    )
    .where(eq(comment.id, commentId))
    .get()

const persist = async (deps: Needs, send: () => Promise<Sent>): Promise<Sent> => {
  const first = await send()
  if (first !== undefined) return first

  for (const ms of RETRY_MS) {
    await deps.wait(ms)
    const again = await send()
    if (again !== undefined) return again
  }

  return undefined
}

const giveUp = ({ db }: Pick<Deps, 'db'>, commentId: string): void => {
  db.update(comment).set({ share: false }).where(eq(comment.id, commentId)).run()
}

const sharing = new Set<string>()

const again = new Set<string>()

interface Plan {
  link: LinkRow
  known: StatusRow | undefined
  body: string
  language: string | null
  in_reply_to_id: string | undefined
}

const planFor = (deps: Needs, commentId: string): Plan | 'never' | undefined => {
  const { db } = deps
  const found = due(db, commentId)
  if (found === undefined || !found.comment.share) return undefined
  if (found.comment.status !== 'visible' || found.comment.removed_at !== null) return undefined

  const link = linkOf(db, found.comment.account_id)
  const above = found.comment.parent_id === null ? undefined : statusOf(db, found.comment.parent_id)
  if (link === undefined || (found.comment.parent_id !== null && above === undefined)) return 'never'

  const threaded = above?.host === link.host

  return {
    link,
    known: statusOf(db, commentId),
    language: found.language,
    in_reply_to_id: threaded ? above.status_id : undefined,
    body: statusText({
      markdown: found.markdown,
      rating: found.ratings ? found.rating : null,
      page_url: found.page_url,
      mention: above === undefined || above.handle === link.handle ? undefined : above.handle,
      tags: found.comment.parent_id === null ? found.tags : [],
      max_characters: link.max_characters,
    }),
  }
}

const settled = ({ known, link, body }: Plan): boolean =>
  known !== undefined && (known.kind !== 'posted' || known.host !== link.host || known.body === body)

const share = async (deps: Needs, commentId: string): Promise<void> => {
  const plan = planFor(deps, commentId)
  if (plan === 'never') return giveUp(deps, commentId)
  if (plan === undefined || settled(plan)) return

  const { link, known, body, language, in_reply_to_id } = plan
  const sent = await persist(deps, () =>
    known === undefined
      ? postStatus(deps, link.host, link.access_token, { status: body, language, in_reply_to_id }, commentId)
      : editStatus(deps, link.host, link.access_token, known.status_id, { status: body, language }),
  )

  if (sent === undefined || sent === 'refused') {
    deps.warn(`Could not post comment ${commentId} to ${link.host}.`)
    if (known === undefined) giveUp(deps, commentId)

    return
  }

  await keep(deps, commentId, plan, sent)
}

const keep = async (
  deps: Needs,
  commentId: string,
  { link, known, body }: Plan,
  sent: Posted,
): Promise<void> => {
  const still = due(deps.db, commentId)
  if (still === undefined || still.comment.removed_at !== null) {
    if (known === undefined) await deleteStatus(deps, link.host, link.access_token, sent.id)

    return
  }

  const at = deps.now()
  const values = { body, uri: sent.uri, url: sent.url, status_id: sent.id }

  const twin = deps.db
    .select({ comment_id: fediStatus.comment_id, kind: fediStatus.kind })
    .from(fediStatus)
    .where(and(eq(fediStatus.uri, sent.uri), ne(fediStatus.comment_id, commentId)))
    .get()
  if (twin !== undefined && twin.kind !== 'imported') {
    deps.warn(`${link.host} answered comment ${commentId} with a post that is already known.`)
    giveUp(deps, commentId)

    return
  }

  deps.db.transaction((tx) => {
    if (twin !== undefined) tx.delete(comment).where(eq(comment.id, twin.comment_id)).run()

    tx.insert(fediStatus)
      .values({
        comment_id: commentId,
        kind: 'posted',
        host: link.host,
        handle: link.handle,
        ...values,
        next_check_at: new Date(at.getTime() + FIRST_CHECK_MS).toISOString(),
        created_at: at.toISOString(),
      })
      .onConflictDoUpdate({ target: fediStatus.comment_id, set: values })
      .run()
  })
}

export const syncShare = async (deps: Needs, commentId: string): Promise<void> => {
  if (sharing.has(commentId)) {
    again.add(commentId)

    return
  }

  sharing.add(commentId)
  try {
    await share(deps, commentId)
  } catch (failure) {
    deps.warn(`Could not post comment ${commentId}: ${String(failure)}`)
  } finally {
    sharing.delete(commentId)
  }

  if (again.delete(commentId)) await syncShare(deps, commentId)
}

export const resumeShares = async (deps: Needs): Promise<void> => {
  const since = new Date(deps.now().getTime() - RESUME_MS).toISOString()
  const waiting = deps.db
    .select({ id: comment.id })
    .from(comment)
    .leftJoin(fediStatus, eq(fediStatus.comment_id, comment.id))
    .where(
      and(
        eq(comment.share, true),
        eq(comment.status, 'visible'),
        isNull(comment.removed_at),
        isNull(fediStatus.comment_id),
        gt(comment.created_at, since),
      ),
    )
    .limit(RESUMED_AT_A_TIME)
    .all()

  for (const row of waiting) await syncShare(deps, row.id)
}

export interface Shared {
  status: StatusRow
  link: LinkRow
}

export const sharedOf = (db: Database, commentId: string, accountId: string): Shared | undefined => {
  const status = statusOf(db, commentId)
  const link = linkOf(db, accountId)

  return status?.kind === 'posted' && link !== undefined && link.host === status.host
    ? { status, link }
    : undefined
}

export const unshare = async (deps: Needs, shared: Shared | undefined): Promise<void> => {
  if (shared === undefined) return

  deps.db.delete(fediStatus).where(eq(fediStatus.comment_id, shared.status.comment_id)).run()
  await deleteStatus(deps, shared.link.host, shared.link.access_token, shared.status.status_id)
}
