import { migrate } from 'drizzle-orm/node-sqlite/migrator'
import path from 'node:path'

import type { DbHandle } from './client.ts'

export const migrationsFolder = path.join(import.meta.dirname, '..', '..', 'drizzle')

export const runMigrations = (handle: DbHandle, folder: string = migrationsFolder): void => {
  const { db, client } = handle

  client.exec('PRAGMA foreign_keys = OFF')
  try {
    if (client.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 0) {
      throw new Error('Could not disable foreign keys before migrating; refusing to continue.')
    }

    migrate(db, { migrationsFolder: folder })

    const violations = client.prepare('PRAGMA foreign_key_check').all()
    if (violations.length > 0) {
      throw new Error(`Migration left ${violations.length} foreign key violation(s); refusing to continue.`)
    }
  } finally {
    client.exec('PRAGMA foreign_keys = ON')
  }
}
