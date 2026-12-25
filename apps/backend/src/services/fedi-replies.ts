import { and, asc, eq, inArray, isNotNull, lte, or } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'
import type { SiteRow } from './comments.ts'
import type { StatusRow } from './fediverse.ts'
import type { Actor, Reply } from './mastodon.ts'

import { countOf } from '../db/count.ts'
import { isUniqueViolation } from '../db/errors.ts'
import { account, comment, commentVersion, fediApp, fediStatus, page, site } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { nameOf } from './accounts.ts'
import { MAX_VERSIONS, trusted } from './comments.ts'
import { storeAvatar } from './images.ts'
import { plainHtml } from './markdown.ts'
import { actorAt, originalOf, repliesTo, sameHost, statusGone } from './mastodon.ts'
import { notifyOwners } from './notify.ts'

const MINUTE = 60_000

const HOUR = 60 * MINUTE

const DAY = 24 * HOUR

const AT_A_TIME = 10

const MOST_REPLIES = 200

const MOST_CHARS = 5000

const GONE_CHECKS = 5

const NEW_AT_A_TIME = 20

const MOST_DOUBTS = 3

const KEPT_DOUBTS = 5000

const MOST_FAILURES = 10

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

const entity = (whole: string, name: string): string => {
  if (name.startsWith('#')) {
    const code = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)

    return code > 31 && code < 0x11_00_00 && (code < 0xd8_00 || code > 0xdf_ff)
      ? String.fromCodePoint(code)
      : ''
  }

  return ENTITIES[name] ?? whole
}

const untagged = (html: string): string =>
  html
    .split('<')
    .map((part, index) => (index === 0 ? part : part.slice(part.indexOf('>') + 1)))
    .join('')

export const textOfHtml = (html: string): string =>
  untagged(
    html
      .slice(0, MOST_CHARS * 4)
      .replaceAll(/<br\s*\/?>/gi, '\n')
      .replaceAll(/<\/p\s*>/gi, '\n\n'),
  )
    .replaceAll(/&(#x?[0-9a-f]{1,6}|[a-z]{2,6});/gi, entity)
    .replaceAll(/^(\s*@[\w.-]+(@[\w.-]+)?)+\s*/g, '')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MOST_CHARS)

export const nextCheck = (postedAt: number, now: number, failures: number): string | null => {
  if (failures >= MOST_FAILURES) return null

  const age = now - postedAt
  const usual =
    [
      { until: DAY, every: 5 * MINUTE },
      { until: 7 * DAY, every: 30 * MINUTE },
      { until: 30 * DAY, every: 6 * HOUR },
      { until: 180 * DAY, every: DAY },
    ].find((step) => age < step.until)?.every ?? null

  return usual === null ? null : new Date(now + Math.min(usual * 2 ** failures, DAY)).toISOString()
}

export type Allowed = (siteId: string) => boolean

interface Root {
  status: StatusRow
  comment: typeof comment.$inferSelect
  site: SiteRow
}

const rootOf = ({ db }: Pick<Deps, 'db'>, status: StatusRow): Root | undefined =>
  db
    .select({ status: fediStatus, comment, site })
    .from(fediStatus)
    .innerJoin(comment, eq(comment.id, fediStatus.comment_id))
    .innerJoin(page, eq(page.id, comment.page_id))
    .innerJoin(site, eq(site.id, page.site_id))
    .where(eq(fediStatus.comment_id, status.comment_id))
    .get()

interface Sure {
  content: string
  url: string
  load: () => Promise<Actor | undefined>
}

const doubted = new Map<string, number>()

const doubt = (uri: string): undefined => {
  if (doubted.size >= KEPT_DOUBTS) doubted.clear()
  doubted.set(uri, (doubted.get(uri) ?? 0) + 1)

  return undefined
}

const vouched = async (
  deps: Deps,
  host: string,
  reply: Reply,
  thread: Set<string>,
): Promise<Sure | undefined> => {
  if (sameHost(host, reply.uri, reply.actor.url)) {
    return { content: reply.content, url: reply.actor.url, load: () => Promise.resolve(reply.actor) }
  }
  if ((doubted.get(reply.uri) ?? 0) >= MOST_DOUBTS) return undefined

  const original = await originalOf(deps, reply.uri)
  if (original?.in_reply_to == null || !thread.has(original.in_reply_to)) return doubt(reply.uri)

  return { content: original.content, url: original.actor, load: () => actorAt(deps, original.actor) }
}

const remoteAccount = async (deps: Deps, { url, load }: Sure): Promise<Account | undefined> => {
  const { db } = deps
  const known = db
    .select()
    .from(account)
    .where(and(eq(account.kind, 'remote'), eq(account.remote_url, url)))
    .get()
  if (known !== undefined) return known

  const actor = await load()
  if (actor === undefined) return undefined

  const at = deps.now().toISOString()
  const made: Account = {
    id: newId(),
    kind: 'remote',
    remote_url: url,
    display_name: nameOf(actor.name ?? actor.username),
    email: null,
    avatar_at: null,
    role: 'user',
    blocked_at: null,
    blocked_note: null,
    created_at: at,
    last_seen_at: at,
  }
  db.insert(account).values(made).run()
  if (actor.avatar_url !== null) void storeAvatar(deps, made.id, actor.avatar_url)

  return made
}

const htmlFor = async (deps: Deps, accountId: string, markdown: string): Promise<string> =>
  (await deps.sandbox({ kind: 'markdown', text: markdown, account_id: accountId })).value ??
  plainHtml(markdown)

const firstStatus = (deps: Deps, row: SiteRow, author: Account): 'visible' | 'pending' => {
  if (row.moderation === 'open') return 'visible'

  return row.moderation === 'first' && trusted(deps.db, row.id, author.id) ? 'visible' : 'pending'
}

const bring = async (deps: Deps, root: Root, reply: Reply, sure: Sure, allowed: Allowed): Promise<void> => {
  const { db } = deps
  const markdown = textOfHtml(sure.content)
  if (markdown === '') return

  const author = await remoteAccount(deps, sure)
  if (author === undefined) {
    doubt(reply.uri)

    return
  }
  if (author.blocked_at !== null) return

  const html = await htmlFor(deps, author.id, markdown)
  const id = newId()
  const at = deps.now()
  const status = firstStatus(deps, root.site, author)
  const written = new Date(Math.min(Date.parse(reply.created_at), at.getTime())).toISOString()

  try {
    db.transaction((tx) => {
      tx.insert(comment)
        .values({
          id,
          page_id: root.comment.page_id,
          parent_id: root.comment.parent_id ?? root.comment.id,
          account_id: author.id,
          origin: 'activitypub',
          status,
          created_at: written,
        })
        .run()
      tx.insert(commentVersion)
        .values({
          id: newId(),
          comment_id: id,
          markdown,
          html,
          held: status !== 'visible',
          created_at: written,
        })
        .run()
      tx.insert(fediStatus)
        .values({
          comment_id: id,
          kind: 'imported',
          host: root.status.host,
          status_id: reply.id,
          uri: reply.uri,
          url: reply.url,
          handle: reply.handle,
          body: '',
          root_comment_id: root.comment.id,
          edited_at: reply.edited_at,
          created_at: at.toISOString(),
        })
        .run()
    })
  } catch (failure) {
    if (isUniqueViolation(failure)) return
    throw failure
  }

  void notifyOwners(
    deps,
    root.site,
    root.comment.page_id,
    { id, status, markdown, rating: null, author: { id: author.id, name: author.display_name } },
    () => allowed(root.site.id),
  )
}

const revise = async (deps: Deps, root: Root, known: StatusRow, reply: Reply, sure: Sure): Promise<void> => {
  const { db } = deps
  const row = db.select().from(comment).where(eq(comment.id, known.comment_id)).get()
  const markdown = textOfHtml(sure.content)
  db.update(fediStatus)
    .set({ edited_at: reply.edited_at })
    .where(eq(fediStatus.comment_id, known.comment_id))
    .run()
  if (row === undefined || markdown === '') return
  if (countOf(db, commentVersion, eq(commentVersion.comment_id, row.id)) >= MAX_VERSIONS) return

  const html = await htmlFor(deps, row.account_id, markdown)
  const again = row.status === 'visible' && root.site.moderation === 'all'

  db.transaction((tx) => {
    tx.insert(commentVersion)
      .values({
        id: newId(),
        comment_id: row.id,
        markdown,
        html,
        held: again || row.status !== 'visible',
        created_at: deps.now().toISOString(),
      })
      .run()
    if (again) tx.update(comment).set({ status: 'pending' }).where(eq(comment.id, row.id)).run()
  })
}

const clearGone = async (deps: Deps, root: Root, seen: Set<string>): Promise<void> => {
  const { db } = deps
  const missing = db
    .select()
    .from(fediStatus)
    .where(and(eq(fediStatus.kind, 'imported'), eq(fediStatus.root_comment_id, root.comment.id)))
    .all()
    .filter((row) => !seen.has(row.uri))
    .slice(0, GONE_CHECKS)

  for (const row of missing) {
    if (await statusGone(deps, row.host, row.status_id)) {
      db.delete(comment).where(eq(comment.id, row.comment_id)).run()
    }
  }
}

const homeOf = ({ db }: Pick<Deps, 'db'>, host: string): string =>
  db.select({ domain: fediApp.domain }).from(fediApp).where(eq(fediApp.host, host)).get()?.domain ?? host

const settle = (deps: Deps, root: Root, failures: number): void => {
  deps.db
    .update(fediStatus)
    .set({
      failures,
      next_check_at: nextCheck(Date.parse(root.status.created_at), deps.now().getTime(), failures),
    })
    .where(eq(fediStatus.comment_id, root.comment.id))
    .run()
}

const threadOf = ({ db }: Pick<Deps, 'db'>, root: Root): Set<string> => {
  const top = root.comment.parent_id ?? root.comment.id

  return new Set(
    db
      .select({ uri: fediStatus.uri })
      .from(fediStatus)
      .innerJoin(comment, eq(comment.id, fediStatus.comment_id))
      .where(or(eq(comment.id, top), eq(comment.parent_id, top)))
      .all()
      .map((row) => row.uri),
  )
}

const knownAmong = ({ db }: Pick<Deps, 'db'>, replies: Reply[]): Map<string, StatusRow> =>
  new Map(
    (replies.length === 0
      ? []
      : db
          .select()
          .from(fediStatus)
          .where(
            inArray(
              fediStatus.uri,
              replies.map((reply) => reply.uri),
            ),
          )
          .all()
    ).map((row) => [row.uri, row]),
  )

const take = async (deps: Deps, root: Root, replies: Reply[], allowed: Allowed): Promise<void> => {
  const known = knownAmong(deps, replies)
  const thread = threadOf(deps, root)
  const fresh = replies
    .filter((reply) => {
      const row = known.get(reply.uri)

      return row === undefined || (row.kind === 'imported' && row.edited_at !== reply.edited_at)
    })
    .slice(0, NEW_AT_A_TIME)

  for (const reply of fresh) {
    const row = known.get(reply.uri)
    const sure = await vouched(deps, root.status.host, reply, thread)
    if (sure === undefined) continue

    if (row === undefined) await bring(deps, root, reply, sure, allowed)
    else await revise(deps, root, row, reply, sure)
    thread.add(reply.uri)
  }
}

const check = async (deps: Deps, root: Root, allowed: Allowed): Promise<void> => {
  const { db } = deps
  if (root.comment.removed_at !== null) {
    db.delete(fediStatus).where(eq(fediStatus.comment_id, root.comment.id)).run()

    return
  }
  if (root.comment.status !== 'visible') return settle(deps, root, 0)

  const found = await repliesTo(deps, root.status.host, homeOf(deps, root.status.host), root.status.status_id)
  if (found === undefined) return settle(deps, root, root.status.failures + 1)
  if (found === 'gone') {
    db.delete(fediStatus).where(eq(fediStatus.comment_id, root.comment.id)).run()

    return
  }

  const replies = found.slice(0, MOST_REPLIES)

  await take(deps, root, replies, allowed)
  await clearGone(deps, root, new Set(replies.map((reply) => reply.uri)))
  settle(deps, root, 0)
}

export const checkReplies = async (deps: Deps, allowed: Allowed): Promise<number> => {
  const due = deps.db
    .select()
    .from(fediStatus)
    .where(
      and(
        eq(fediStatus.kind, 'posted'),
        isNotNull(fediStatus.next_check_at),
        lte(fediStatus.next_check_at, deps.now().toISOString()),
      ),
    )
    .orderBy(asc(fediStatus.next_check_at))
    .limit(AT_A_TIME)
    .all()

  for (const status of due) {
    const root = rootOf(deps, status)
    if (root === undefined) continue

    try {
      await check(deps, root, allowed)
    } catch (failure) {
      deps.warn(`Could not read replies to ${status.url}: ${String(failure)}`)
      settle(deps, root, status.failures + 1)
    }
  }

  return due.length
}
