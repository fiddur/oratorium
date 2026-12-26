import { and, asc, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'
import type { SiteRow } from './comments.ts'
import type { StatusRow } from './fediverse.ts'
import type { Actor, Reply } from './mastodon.ts'

import { countOf } from '../db/count.ts'
import { isUniqueViolation } from '../db/errors.ts'
import { account, comment, commentVersion, fediApp, fediStatus, page, site } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { accountOf, nameOf } from './accounts.ts'
import { announce } from './announce.ts'
import { MAX_VERSIONS, trusted } from './comments.ts'
import { storeAvatar } from './images.ts'
import { plainHtml } from './markdown.ts'
import { actorAt, originalGone, originalOf, repliesTo, sameHost, statusGone, toldBy } from './mastodon.ts'
import { notifyOwners } from './notify.ts'
import { createPace } from './pace.ts'

const MINUTE = 60_000

const HOUR = 60 * MINUTE

const DAY = 24 * HOUR

const AT_A_TIME = 10

const MOST_REPLIES = 200

const MOST_CHARS = 5000

const GONE_CHECKS = 5

const STILL_THERE_CHECKS = 2

const MOST_FETCHES_A_SERVER = 60

const MOST_FETCHES_A_POST = 12

const MOST_UNDER_ONE = 200

const FROM_ONE_SERVER_A_DAY = 500

const KEPT = 5000

const RETRY_AFTER = [10 * MINUTE, HOUR]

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
  actor: Actor
}

export interface Memory {
  waits: Map<string, { tries: number; until: number }>
  actors: Map<string, Actor>
  refusing: Map<string, number>
  gone_from: Map<string, number>
  may_bring: (host: string, at: number) => boolean
}

export const createMemory = (): Memory => ({
  waits: new Map(),
  actors: new Map(),
  refusing: new Map(),
  gone_from: new Map(),
  may_bring: createPace(FROM_ONE_SERVER_A_DAY, DAY),
})

interface Pass {
  fetches: Map<string, number>
  here: number
  now: number
  memory: Memory
}

const putOff = ({ now, memory: { waits } }: Pass, key: string, long = false): undefined => {
  if (waits.size >= KEPT) waits.clear()

  const tries = (waits.get(key)?.tries ?? 0) + 1
  waits.set(key, { tries, until: now + (long ? DAY : (RETRY_AFTER[tries - 1] ?? DAY)) })

  return undefined
}

const ready = ({ now, memory }: Pass, key: string): boolean => (memory.waits.get(key)?.until ?? 0) <= now

const actorOf = async (
  deps: Deps,
  root: Root,
  id: string,
  pass: Pass,
): Promise<Actor | 'refused' | undefined> => {
  const { actors } = pass.memory
  const known = actors.get(id)
  if (known !== undefined) return known

  fetched(root, pass)
  const found = await actorAt(deps, id)
  if (found === undefined || found === 'refused') return found
  if (actors.size >= KEPT) actors.clear()
  actors.set(id, found)

  return found
}

const keyOf = (root: Root, uri: string): string => `${root.comment.id} ${uri}`

const usedUp = (root: Root, pass: Pass): boolean =>
  (pass.fetches.get(root.status.host) ?? 0) >= MOST_FETCHES_A_SERVER

const fetched = (root: Root, pass: Pass, count = 1): void => {
  pass.fetches.set(root.status.host, (pass.fetches.get(root.status.host) ?? 0) + count)
  pass.here += count
}

const hostOf = (address: string): string => URL.parse(address)?.host ?? ''

const refuses = ({ now, memory }: Pass, uri: string): boolean => (memory.refusing.get(hostOf(uri)) ?? 0) > now

const fromTheirApi = async (
  deps: Deps,
  root: Root,
  uri: string,
  thread: Set<string>,
  pass: Pass,
): Promise<Sure | undefined> => {
  fetched(root, pass, 2)
  const told = await toldBy(deps, uri)

  return told === undefined || told.in_reply_to === null || !thread.has(told.in_reply_to) ? undefined : told
}

const fromTheirDocuments = async (
  deps: Deps,
  root: Root,
  uri: string,
  thread: Set<string>,
  pass: Pass,
): Promise<Sure | 'refused' | undefined> => {
  fetched(root, pass)
  const original = await originalOf(deps, uri)
  if (original === undefined || original === 'refused') return original
  if (original.in_reply_to === null || !thread.has(original.in_reply_to)) return undefined

  const actor = await actorOf(deps, root, original.actor, pass)

  return actor === undefined || actor === 'refused'
    ? actor
    : { content: original.content, url: original.url, actor }
}

const vouched = async (
  deps: Deps,
  root: Root,
  reply: Reply,
  thread: Set<string>,
  pass: Pass,
): Promise<Sure | undefined> => {
  if (isLocal(root, reply)) return { content: reply.content, url: reply.url, actor: reply.actor }

  const read = refuses(pass, reply.uri)
    ? 'refused'
    : await fromTheirDocuments(deps, root, reply.uri, thread, pass)
  if (read === 'refused') {
    const { refusing } = pass.memory
    if (refusing.size >= KEPT) refusing.clear()
    if (!refuses(pass, reply.uri)) refusing.set(hostOf(reply.uri), pass.now + DAY)
  }
  const sure = read === 'refused' ? await fromTheirApi(deps, root, reply.uri, thread, pass) : read

  return sure ?? putOff(pass, keyOf(root, reply.uri))
}

const isLocal = (root: Root, reply: Reply): boolean => sameHost(root.status.host, reply.uri, reply.actor.url)

const remoteOf = ({ db }: Pick<Deps, 'db'>, url: string): Account | undefined =>
  db
    .select()
    .from(account)
    .where(and(eq(account.kind, 'remote'), eq(account.remote_url, url)))
    .get()

const remoteAccount = (deps: Deps, actor: Actor): Account => {
  const { db } = deps
  const known = remoteOf(deps, actor.url)
  if (known !== undefined) return known

  const at = deps.now().toISOString()
  const made: Account = {
    id: newId(),
    kind: 'remote',
    remote_url: actor.url,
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

const isBlocked = (person: Account | undefined): boolean => person !== undefined && person.blocked_at !== null

const bring = async (
  deps: Deps,
  root: Root,
  reply: Reply,
  sure: Sure,
  allowed: Allowed,
  pass: Pass,
): Promise<'brought' | 'unwanted' | 'full'> => {
  const { db } = deps
  const markdown = textOfHtml(sure.content)
  if (markdown === '' || isBlocked(remoteOf(deps, sure.actor.url))) return 'unwanted'
  if (!pass.memory.may_bring(root.status.host, pass.now)) return 'full'

  const author = remoteAccount(deps, sure.actor)

  const html = await htmlFor(deps, author.id, markdown)
  const id = newId()
  const at = deps.now()
  const status = firstStatus(deps, root.site, author)
  const earliest = Date.parse(root.comment.created_at)
  const written = new Date(
    Math.max(Math.min(Date.parse(reply.created_at), at.getTime()), earliest),
  ).toISOString()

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
          url: sure.url,
          handle: reply.handle,
          body: '',
          root_comment_id: root.comment.id,
          edited_at: reply.edited_at,
          created_at: at.toISOString(),
        })
        .run()
    })
  } catch (failure) {
    if (isUniqueViolation(failure)) return 'brought'
    throw failure
  }

  void notifyOwners(
    deps,
    root.site,
    root.comment.page_id,
    { id, status, markdown, rating: null, author: { id: author.id, name: author.display_name } },
    () => allowed(root.site.id),
  )
  void announce(deps, id)

  return 'brought'
}

const siteOfComment = ({ db }: Pick<Deps, 'db'>, commentId: string) =>
  db
    .select({ comment, site })
    .from(comment)
    .innerJoin(page, eq(page.id, comment.page_id))
    .innerJoin(site, eq(site.id, page.site_id))
    .where(eq(comment.id, commentId))
    .get()

const revise = async (deps: Deps, known: StatusRow, reply: Reply, sure: Sure): Promise<void> => {
  const { db } = deps
  const found = siteOfComment(deps, known.comment_id)
  const markdown = textOfHtml(sure.content)
  db.update(fediStatus)
    .set({ edited_at: reply.edited_at })
    .where(eq(fediStatus.comment_id, known.comment_id))
    .run()
  if (found === undefined || markdown === '') return
  if (accountOf(db, found.comment.account_id)?.blocked_at !== null) return

  const row = found.comment
  const versions = db
    .select({ markdown: commentVersion.markdown })
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, row.id))
    .orderBy(sql`rowid desc`)
    .all()
  if (versions[0]?.markdown === markdown || versions.length >= MAX_VERSIONS) return

  const html = await htmlFor(deps, row.account_id, markdown)
  const again = row.status === 'visible' && found.site.moderation === 'all'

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
  if (again) void announce(deps, row.id)
}

const takeTurns = <Row>(rows: Row[], turn: number, count: number): Row[] => {
  const from = (turn * count) % Math.max(rows.length, 1)

  return [...rows.slice(from), ...rows.slice(0, from)].slice(0, count)
}

const clearGone = async (deps: Deps, root: Root, seen: Set<string>, { memory }: Pass): Promise<void> => {
  const { db } = deps
  const brought = db
    .select()
    .from(fediStatus)
    .where(and(eq(fediStatus.kind, 'imported'), eq(fediStatus.root_comment_id, root.comment.id)))
    .orderBy(asc(fediStatus.created_at), asc(fediStatus.comment_id))
    .all()
  const turn = memory.gone_from.get(root.comment.id) ?? 0
  if (memory.gone_from.size >= KEPT) memory.gone_from.clear()
  memory.gone_from.set(root.comment.id, turn + 1)

  const missing = brought.filter((row) => !seen.has(row.uri))
  const relayed = brought.filter((row) => seen.has(row.uri) && !sameHost(row.host, row.uri))
  for (const row of [
    ...takeTurns(missing, turn, GONE_CHECKS),
    ...takeTurns(relayed, turn, STILL_THERE_CHECKS),
  ]) {
    const gone = sameHost(row.host, row.uri)
      ? await statusGone(deps, row.host, row.status_id)
      : await originalGone(deps, row.uri)
    if (gone) {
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

const countUnder = ({ db }: Pick<Deps, 'db'>, root: Root): number =>
  countOf(
    db,
    fediStatus,
    and(eq(fediStatus.kind, 'imported'), eq(fediStatus.root_comment_id, root.comment.id)),
  )

const authorOf = (
  { db }: Pick<Deps, 'db'>,
  reply: Reply,
  row: StatusRow | undefined,
): Account | undefined => {
  if (row === undefined) return remoteOf({ db }, reply.actor.url)

  return db
    .select({ account })
    .from(comment)
    .innerJoin(account, eq(account.id, comment.account_id))
    .where(eq(comment.id, row.comment_id))
    .get()?.account
}

interface News {
  reply: Reply
  row: StatusRow | undefined
}

const newsAmong = (deps: Deps, root: Root, replies: Reply[], pass: Pass): News[] => {
  const known = knownAmong(deps, replies)
  const news = replies
    .map((reply) => ({ reply, row: known.get(reply.uri) }))
    .filter(
      ({ reply, row }) =>
        (row === undefined || (row.kind === 'imported' && row.edited_at !== reply.edited_at)) &&
        ready(pass, keyOf(root, reply.uri)) &&
        !isBlocked(authorOf(deps, reply, row)),
    )

  return [...news.filter(({ row }) => row === undefined), ...news.filter(({ row }) => row !== undefined)]
}

const take = async (
  deps: Deps,
  root: Root,
  replies: Reply[],
  allowed: Allowed,
  pass: Pass,
): Promise<'done' | 'cut_short'> => {
  const thread = threadOf(deps, root)
  const room = { left: MOST_UNDER_ONE - countUnder(deps, root) }
  const cut = { short: false }

  for (const { reply, row } of newsAmong(deps, root, replies, pass)) {
    if (row === undefined && room.left <= 0) continue
    if (row === undefined && textOfHtml(reply.content) === '') {
      putOff(pass, keyOf(root, reply.uri), true)
      continue
    }
    if (!isLocal(root, reply)) {
      if (pass.here >= MOST_FETCHES_A_POST) continue
      if (usedUp(root, pass)) {
        cut.short = true
        continue
      }
    }

    const sure = await vouched(deps, root, reply, thread, pass)
    if (sure === undefined) continue

    thread.add(reply.uri)
    if (row !== undefined) {
      await revise(deps, row, reply, sure)
      continue
    }

    const outcome = await bring(deps, root, reply, sure, allowed, pass)
    if (outcome === 'full') return 'done'
    if (outcome === 'brought') room.left -= 1
    else putOff(pass, keyOf(root, reply.uri), true)
  }

  return cut.short ? 'cut_short' : 'done'
}

const check = async (deps: Deps, root: Root, allowed: Allowed, pass: Pass): Promise<void> => {
  const { db } = deps
  if (root.comment.removed_at !== null) {
    db.delete(fediStatus).where(eq(fediStatus.comment_id, root.comment.id)).run()

    return
  }
  if (root.comment.status !== 'visible') return settle(deps, root, 0)
  if (accountOf(db, root.comment.account_id)?.blocked_at !== null) return settle(deps, root, 0)

  const found = await repliesTo(deps, root.status.host, homeOf(deps, root.status.host), root.status.status_id)
  if (found === undefined) return settle(deps, root, root.status.failures + 1)
  if (found === 'gone') {
    db.transaction((tx) => {
      tx.delete(fediStatus).where(eq(fediStatus.comment_id, root.comment.id)).run()
      tx.update(comment).set({ share: false }).where(eq(comment.id, root.comment.id)).run()
    })

    return
  }

  const replies = found.slice(0, MOST_REPLIES)

  if ((await take(deps, root, replies, allowed, pass)) === 'cut_short') return

  await clearGone(deps, root, new Set(replies.map((reply) => reply.uri)), pass)
  settle(deps, root, 0)
}

export const checkReplies = async (deps: Deps, allowed: Allowed, memory: Memory): Promise<number> => {
  const pass: Pass = { fetches: new Map(), here: 0, now: deps.now().getTime(), memory }
  const waiting = deps.db
    .select()
    .from(fediStatus)
    .where(
      and(
        eq(fediStatus.kind, 'posted'),
        isNotNull(fediStatus.next_check_at),
        lte(fediStatus.next_check_at, new Date(pass.now).toISOString()),
      ),
    )
    .orderBy(asc(fediStatus.next_check_at))
    .limit(AT_A_TIME)
    .all()

  for (const status of waiting) {
    const root = rootOf(deps, status)
    if (root === undefined) continue

    pass.here = 0
    try {
      await check(deps, root, allowed, pass)
    } catch (failure) {
      deps.warn(`Could not read replies to ${status.url}: ${String(failure)}`)
      settle(deps, root, status.failures + 1)
    }
  }

  return waiting.length
}
