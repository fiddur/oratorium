import type { Comment } from '@oratorium/shared'

import { and, eq, isNotNull } from 'drizzle-orm'

import type { Deps } from '../deps.ts'
import type { SiteRow } from './comments.ts'

import { account, page, siteOwner } from '../db/schema.ts'
import { excerptOf } from './markdown.ts'

export const notifyOwners = async (
  deps: Deps,
  row: SiteRow,
  pageId: string,
  made: Comment,
): Promise<void> => {
  const { db, config, send_mail } = deps
  if (send_mail === undefined || row.notify === 'none') return
  if (row.notify === 'held' && made.status !== 'pending') return

  const to = db
    .select({ id: account.id, email: account.email })
    .from(siteOwner)
    .innerJoin(account, eq(account.id, siteOwner.account_id))
    .where(and(eq(siteOwner.site_id, row.id), isNotNull(account.email)))
    .all()
    .flatMap((owner) => (owner.email === null || owner.id === made.author?.id ? [] : [owner.email]))
  if (to.length === 0) return

  const where = db.select().from(page).where(eq(page.id, pageId)).get()
  const held = made.status === 'pending'

  try {
    await send_mail({
      to,
      subject: held
        ? `A comment on ${row.name} is waiting for approval`
        : `New comment on ${row.name} from ${made.author?.name ?? 'someone'}`,
      text: [
        `${made.author?.name ?? 'Someone'} wrote on ${where?.title || where?.url || row.name}:`,
        '',
        excerptOf(made.markdown ?? '', 600),
        '',
        held
          ? `Approve or hide it: ${config.public_url}/admin/comments/${made.id}`
          : `Read it: ${where?.url ?? ''}`,
        `All comments: ${config.public_url}/admin/`,
      ].join('\n'),
    })
  } catch (failure) {
    deps.warn(`Could not send the owner notice for ${row.id}: ${String(failure)}`)
  }
}
