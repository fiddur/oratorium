import type { Author, Comment } from '@oratorium/shared'

import { and, eq, isNotNull, isNull } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { SiteRow } from './comments.ts'

import { account, page, siteOwner } from '../db/schema.ts'
import { excerptOf } from './markdown.ts'
import { mailServerOf } from './settings.ts'

const recipients = ({ db }: Pick<Deps, 'db'>, siteId: string, authorId: string | undefined): string[] =>
  db
    .select({ id: account.id, email: account.email })
    .from(siteOwner)
    .innerJoin(account, eq(account.id, siteOwner.account_id))
    .where(and(eq(siteOwner.site_id, siteId), isNotNull(account.email), isNull(account.blocked_at)))
    .all()
    .flatMap((owner) => (owner.email === null || owner.id === authorId ? [] : [owner.email]))

export type Noticed = Pick<Comment, 'id' | 'status' | 'markdown' | 'rating'> & {
  author: Pick<Author, 'id' | 'name'> | null
}

const wanted = (row: SiteRow, made: Noticed): boolean =>
  row.notify === 'all' || (row.notify === 'held' && made.status === 'pending')

const mailFor = (
  { db, config }: Pick<Deps, 'db' | 'config'>,
  row: SiteRow,
  pageId: string,
  made: Noticed,
) => {
  const where = db.select().from(page).where(eq(page.id, pageId)).get()
  const name = made.author?.name ?? 'Someone'
  const held = made.status === 'pending'
  const link = held
    ? `Approve or hide it: ${config.public_url}/admin/comments/${made.id}`
    : `Read it: ${where?.url ?? ''}`

  return {
    subject: held
      ? `A comment on ${row.name} is waiting for approval`
      : `New comment on ${row.name} from ${name}`,
    text: [
      `${name} wrote on ${where?.title || where?.url || row.name}${made.rating === null ? '' : `, with ${made.rating} of 5 stars`}:`,
      '',
      excerptOf(made.markdown ?? '', 600),
      '',
      link,
      `All comments: ${config.public_url}/admin/`,
    ].join('\n'),
  }
}

export const notifyOwners = async (
  deps: Deps,
  row: SiteRow,
  pageId: string,
  made: Noticed,
  allowed: () => boolean,
): Promise<void> => {
  const server = mailServerOf(deps)
  if (server === undefined || !wanted(row, made)) return

  const to = recipients(deps, row.id, made.author?.id)
  if (to.length === 0 || !allowed()) return

  try {
    await deps.send_mail(server, { to, ...mailFor(deps, row, pageId, made) })
  } catch (failure) {
    deps.warn(`Could not send the owner notice for ${row.id}: ${String(failure)}`)
  }
}
