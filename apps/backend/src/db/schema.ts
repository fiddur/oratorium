import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'

import { commentStatuses, moderationModes, notifyModes, providerKinds, roles } from '@oratorium/shared'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export const provider = sqliteTable('provider', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: providerKinds }).notNull(),
  label: text('label').notNull(),
  issuer: text('issuer'),
  client_id: text('client_id').notNull(),
  client_secret: text('client_secret').notNull(),
  scopes: text('scopes').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  position: integer('position').notNull(),
  created_at: text('created_at').notNull(),
})

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['local', 'remote'] })
    .notNull()
    .default('local'),
  remote_url: text('remote_url'),
  display_name: text('display_name').notNull(),
  email: text('email'),
  avatar_at: text('avatar_at'),
  role: text('role', { enum: roles }).notNull().default('user'),
  blocked_at: text('blocked_at'),
  blocked_note: text('blocked_note'),
  created_at: text('created_at').notNull(),
  last_seen_at: text('last_seen_at'),
})

export const identity = sqliteTable(
  'identity',
  {
    provider_id: text('provider_id').notNull(),
    subject: text('subject').notNull(),
    account_id: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider_id, table.subject] }),
    index('identity_account_idx').on(table.account_id),
  ],
)

export const session = sqliteTable(
  'session',
  {
    token_hash: text('token_hash').primaryKey(),
    account_id: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    origin: text('origin').notNull(),
    created_at: text('created_at').notNull(),
    expires_at: text('expires_at').notNull(),
  },
  (table) => [index('session_account_idx').on(table.account_id)],
)

export const login = sqliteTable('login', {
  state: text('state').primaryKey(),
  ticket_hash: text('ticket_hash').notNull().unique(),
  provider_id: text('provider_id').notNull(),
  code_verifier: text('code_verifier').notNull(),
  origin: text('origin').notNull(),
  site_id: text('site_id'),
  setup: integer('setup', { mode: 'boolean' }).notNull(),
  return_url: text('return_url'),
  account_id: text('account_id'),
  code_hash: text('code_hash'),
  created_at: text('created_at').notNull(),
})

export const site = sqliteTable('site', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  origins: text('origins', { mode: 'json' }).$type<string[]>().notNull(),
  moderation: text('moderation', { enum: moderationModes }).notNull(),
  notify: text('notify', { enum: notifyModes }).notNull(),
  ratings: integer('ratings', { mode: 'boolean' }).notNull().default(false),
  created_at: text('created_at').notNull(),
})

export const siteOwner = sqliteTable(
  'site_owner',
  {
    site_id: text('site_id')
      .notNull()
      .references(() => site.id, { onDelete: 'cascade' }),
    account_id: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.site_id, table.account_id] }),
    index('site_owner_account_idx').on(table.account_id),
  ],
)

export const page = sqliteTable(
  'page',
  {
    id: text('id').primaryKey(),
    site_id: text('site_id')
      .notNull()
      .references(() => site.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('page_site_key_idx').on(table.site_id, table.key)],
)

export const comment = sqliteTable(
  'comment',
  {
    id: text('id').primaryKey(),
    page_id: text('page_id')
      .notNull()
      .references(() => page.id, { onDelete: 'cascade' }),
    parent_id: text('parent_id').references((): AnySQLiteColumn => comment.id, { onDelete: 'cascade' }),
    account_id: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    origin: text('origin', { enum: ['local', 'activitypub', 'webmention'] })
      .notNull()
      .default('local'),
    status: text('status', { enum: commentStatuses }).notNull(),
    rating: integer('rating'),
    removed_at: text('removed_at'),
    created_at: text('created_at').notNull(),
  },
  (table) => [
    index('comment_page_idx').on(table.page_id, table.created_at),
    index('comment_account_idx').on(table.account_id),
    index('comment_status_idx').on(table.status, table.created_at),
  ],
)

export const commentVersion = sqliteTable(
  'comment_version',
  {
    id: text('id').primaryKey(),
    comment_id: text('comment_id')
      .notNull()
      .references(() => comment.id, { onDelete: 'cascade' }),
    markdown: text('markdown').notNull(),
    html: text('html').notNull(),
    held: integer('held', { mode: 'boolean' }).notNull().default(false),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('comment_version_comment_idx').on(table.comment_id, table.created_at)],
)

export const image = sqliteTable(
  'image',
  {
    id: text('id').primaryKey(),
    account_id: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    content_type: text('content_type').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('image_account_idx').on(table.account_id)],
)
