import { drizzle } from 'drizzle-orm/node-sqlite'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface DbHandle {
  db: ReturnType<typeof drizzle>
  client: DatabaseSync
  close: () => void
}

const IN_MEMORY = ':memory:'

export const createDb = ({ url }: { url: string }): DbHandle => {
  if (url.trim() === '') throw new Error('Database url is empty; pass a file path or ":memory:".')

  if (url !== IN_MEMORY) {
    mkdirSync(path.dirname(url), { recursive: true, mode: 0o700 })
    closeSync(openSync(url, 'a', 0o600))
    chmodSync(url, 0o600)
  }

  const client = new DatabaseSync(url)
  client.exec('PRAGMA foreign_keys = ON')
  client.exec('PRAGMA busy_timeout = 5000')

  if (url !== IN_MEMORY) {
    client.exec('PRAGMA journal_mode = WAL')
    client.exec('PRAGMA synchronous = NORMAL')
  }

  return { db: drizzle({ client }), client, close: () => client.close() }
}

export type Database = DbHandle['db']

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

export type Reader = Database | Transaction
