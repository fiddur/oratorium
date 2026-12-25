import type { SQL } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

import { count } from 'drizzle-orm'

import type { Reader } from './client.ts'

export const countOf = (db: Reader, table: SQLiteTable, where: SQL | undefined): number =>
  db.select({ total: count() }).from(table).where(where).get()?.total ?? 0
