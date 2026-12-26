import type { PushChoice, PushLanguage } from '@oratorium/shared'

import { and, eq, isNull, or, sql } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'
import type { Account } from './accounts.ts'
import type { Context } from './comments.ts'
import type { DeviceRow, PushMessage } from './push.ts'

import { account, comment, commentVersion, fediLink, pushDevice } from '../db/schema.ts'
import { accountOf } from './accounts.ts'
import { contextOf, ownerIds } from './comments.ts'
import { followersOf } from './follow.ts'
import { excerptOf } from './markdown.ts'
import { createPace } from './pace.ts'
import { choiceOf, deviceKept, liveSession, sendPush } from './push.ts'

type Kind = 'held' | 'reply' | 'comment'

const NOTICES_AN_HOUR = 40

const HOUR_MS = 3_600_000

const mayTell = createPace(NOTICES_AN_HOUR, HOUR_MS)

const TITLES: Record<PushLanguage, Record<Kind, (name: string, where: string) => string>> = {
  en: {
    held: (name, where) => `Waiting for approval: ${name} on ${where}`,
    reply: (name, where) => `${name} replied on ${where}`,
    comment: (name, where) => `${name} commented on ${where}`,
  },
  sv: {
    held: (name, where) => `Väntar på godkännande: ${name} på ${where}`,
    reply: (name, where) => `${name} svarade på ${where}`,
    comment: (name, where) => `${name} kommenterade på ${where}`,
  },
}

const linkTo = ({ page, comment: { id } }: Context): string => {
  const target = new URL(page.url)
  target.hash = `oratorium-${id}`

  return target.href
}

interface Thread {
  asker: string | undefined
  writers: Set<string>
}

const threadAround = (db: Database, { comment: { parent_id } }: Context): Thread => {
  if (parent_id === null) return { asker: undefined, writers: new Set() }

  const rows = db
    .select({ id: comment.id, account_id: comment.account_id })
    .from(comment)
    .where(and(or(eq(comment.id, parent_id), eq(comment.parent_id, parent_id)), isNull(comment.removed_at)))
    .all()

  return {
    asker: rows.find((row) => row.id === parent_id)?.account_id,
    writers: new Set(rows.map((row) => row.account_id)),
  }
}

const kindsFor = (db: Database, context: Context, approving: boolean) => {
  const owners = ownerIds(db, context.site.id)
  const { asker, writers } = threadAround(db, context)
  const { following, left } = followersOf(db, context.page.id)

  const kindOf = (choice: PushChoice, owns: boolean, answered: boolean, follows: boolean) => {
    const told_as_owner = owns && choice.sites
    if (context.comment.status === 'pending') return told_as_owner ? 'held' : undefined
    if (approving && told_as_owner) return undefined
    if (choice.replies && answered) return 'reply'

    return told_as_owner || (choice.pages && follows) ? 'comment' : undefined
  }

  return (accountId: string): Kind | undefined => {
    const owns = owners.has(accountId)
    const answered = accountId === asker || (writers.has(accountId) && !left.has(accountId))
    const follows = following.has(accountId)

    return owns || answered || follows
      ? kindOf(choiceOf({ db }, accountId), owns, answered, follows)
      : undefined
  }
}

const selvesOf = (db: Database, author: Account | undefined): Set<string> => {
  const linked =
    author?.kind === 'remote' && author.remote_url !== null
      ? db
          .select({ id: fediLink.account_id })
          .from(fediLink)
          .where(eq(fediLink.profile_url, author.remote_url))
          .all()
      : []

  return new Set([author?.id ?? '', ...linked.map((row) => row.id)])
}

const devicesFor = (deps: Pick<Deps, 'db' | 'now'>, siteId: string): DeviceRow[] =>
  deps.db
    .select({ device: pushDevice })
    .from(pushDevice)
    .innerJoin(account, eq(account.id, pushDevice.account_id))
    .where(
      and(
        or(isNull(pushDevice.site_id), eq(pushDevice.site_id, siteId)),
        isNull(account.blocked_at),
        liveSession(deps),
      ),
    )
    .all()
    .map((row) => row.device)

const textOf = (db: Database, { comment: { id }, site }: Context): string => {
  const latest = db
    .select()
    .from(commentVersion)
    .where(eq(commentVersion.comment_id, id))
    .orderBy(sql`rowid desc`)
    .get()
  const stars = site.ratings && latest?.rating != null ? '★'.repeat(latest.rating) : ''

  return `${stars} ${excerptOf(latest?.markdown ?? '')}`.trim()
}

const writerOf = (
  deps: Pick<Deps, 'config' | 'db'>,
  context: Context,
  author: Account | undefined,
): ((kind: Kind, language: PushLanguage) => PushMessage) => {
  const { page, site, comment: made } = context
  const body = textOf(deps.db, context)
  const where = page.title || site.name

  return (kind, language) => ({
    title: TITLES[language][kind](author?.display_name ?? '?', where).slice(0, 120),
    body,
    url: kind === 'held' ? `${deps.config.public_url}/admin/comments/${made.id}` : linkTo(context),
    tag: kind === 'comment' ? page.id : made.id,
  })
}

const tell = async (deps: Deps, commentId: string, approvedBy: string | undefined): Promise<void> => {
  const { db, now } = deps
  const context = contextOf(db, commentId)
  if (context === undefined || context.comment.removed_at !== null) return

  const { status, account_id, announced_at } = context.comment
  if (status === 'hidden' || (status === 'visible' && announced_at !== null)) return

  const at = now()
  if (status === 'visible') {
    db.update(comment).set({ announced_at: at.toISOString() }).where(eq(comment.id, commentId)).run()
  }

  const kindFor = kindsFor(db, context, approvedBy !== undefined)
  const author = accountOf(db, account_id)
  const write = writerOf(deps, context, author)
  const quiet = selvesOf(db, author)
  const kinds = new Map<string, Kind | undefined>()
  const told = new Set<string>()
  const sending: Promise<void>[] = []
  const stands = (): boolean => {
    const row = db.select().from(comment).where(eq(comment.id, commentId)).get()

    return row?.status === status && row.removed_at === null
  }

  for (const device of devicesFor(deps, context.site.id)) {
    const who = device.account_id
    if (quiet.has(who) || who === approvedBy) continue
    if (!kinds.has(who)) {
      const kind = kindFor(who)
      kinds.set(who, kind !== undefined && mayTell(who, at.getTime()) ? kind : undefined)
    }

    const kind = kinds.get(who)
    if (kind === undefined || told.has(device.endpoint)) continue

    told.add(device.endpoint)
    sending.push(
      sendPush(deps, device, write(kind, device.language), () => deviceKept(deps, device) && stands()),
    )
  }

  await Promise.all(sending)
}

export const announce = async (deps: Deps, commentId: string, approvedBy?: string): Promise<void> => {
  try {
    await tell(deps, commentId, approvedBy)
  } catch (failure) {
    deps.warn(`Could not tell about comment ${commentId}: ${String(failure)}`)
  }
}
