import type { Provider, PublicProvider } from '@oratorium/shared'
import type { ProviderInput } from '@oratorium/shared/schemas'

import { eq, max } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import type { Deps } from '../deps.ts'

import { isUniqueViolation } from '../db/errors.ts'
import { identity, provider } from '../db/schema.ts'

type Needs = Pick<Deps, 'db' | 'config'>

export type ProviderRow = typeof provider.$inferSelect

export const redirectUri = ({ config }: Pick<Deps, 'config'>, id: string): string =>
  `${config.public_url}/auth/${id}/callback`

export const providerOf = (db: Database, id: string): ProviderRow | undefined =>
  db.select().from(provider).where(eq(provider.id, id)).get()

const usable = ({ config }: Pick<Deps, 'config'>, row: ProviderRow): boolean =>
  row.enabled && (row.kind !== 'dev' || config.dev_login)

export const usableProvider = (deps: Needs, id: string): ProviderRow | undefined => {
  const row = providerOf(deps.db, id)

  return row !== undefined && usable(deps, row) ? row : undefined
}

const toProvider = (deps: Needs, row: ProviderRow): Provider => ({
  id: row.id,
  kind: row.kind,
  label: row.label,
  issuer: row.issuer,
  client_id: row.client_id,
  has_secret: row.client_secret !== '',
  scopes: row.scopes,
  enabled: row.enabled,
  redirect_uri: redirectUri(deps, row.id),
})

const ordered = (db: Database): ProviderRow[] =>
  db.select().from(provider).orderBy(provider.position, provider.created_at).all()

export const listProviders = (deps: Needs): Provider[] => ordered(deps.db).map((row) => toProvider(deps, row))

export const publicProviders = (deps: Needs): PublicProvider[] =>
  ordered(deps.db)
    .filter((row) => usable(deps, row))
    .map((row) => ({ id: row.id, kind: row.kind, label: row.label }))

export type ProviderError = 'taken' | 'secret' | 'dev_off' | 'missing'

const lacksSecret = (input: ProviderInput): boolean =>
  input.kind !== 'dev' && input.kind !== 'mastodon' && (input.client_secret ?? '') === ''

export const createProvider = (
  deps: Needs & Pick<Deps, 'now'>,
  input: ProviderInput,
): Provider | { error: ProviderError } => {
  const { db } = deps
  if (input.kind === 'dev' && !deps.config.dev_login) return { error: 'dev_off' }
  if (lacksSecret(input)) return { error: 'secret' }

  const last =
    db
      .select({ position: max(provider.position) })
      .from(provider)
      .get()?.position ?? 0

  try {
    db.insert(provider)
      .values({
        id: input.id,
        kind: input.kind,
        label: input.label,
        issuer: input.kind === 'oidc' ? (input.issuer?.replace(/\/+$/, '') ?? null) : null,
        client_id: input.client_id,
        client_secret: input.client_secret ?? '',
        scopes: input.scopes,
        enabled: input.enabled,
        position: last + 1,
        created_at: deps.now().toISOString(),
      })
      .run()
  } catch (failure) {
    if (isUniqueViolation(failure)) return { error: 'taken' }
    throw failure
  }

  const made = providerOf(db, input.id)

  return made === undefined ? { error: 'missing' } : toProvider(deps, made)
}

export const updateProvider = (
  deps: Needs,
  id: string,
  input: ProviderInput,
): Provider | { error: ProviderError } => {
  const { db } = deps
  const known = providerOf(db, id)
  if (known === undefined || known.kind !== input.kind) return { error: 'missing' }

  const issuer = input.kind === 'oidc' ? (input.issuer?.replace(/\/+$/, '') ?? null) : null
  if (issuer !== known.issuer) db.delete(identity).where(eq(identity.provider_id, id)).run()

  db.update(provider)
    .set({
      label: input.label,
      issuer,
      client_id: input.client_id,
      client_secret:
        input.client_secret === undefined || input.client_secret === ''
          ? known.client_secret
          : input.client_secret,
      scopes: input.scopes,
      enabled: input.enabled,
    })
    .where(eq(provider.id, id))
    .run()

  const saved = providerOf(db, id)

  return saved === undefined ? { error: 'missing' } : toProvider(deps, saved)
}

export const removeProvider = ({ db }: Pick<Deps, 'db'>, id: string): boolean => {
  db.delete(identity).where(eq(identity.provider_id, id)).run()

  return db.delete(provider).where(eq(provider.id, id)).run().changes > 0
}

export const orderProviders = ({ db }: Pick<Deps, 'db'>, ids: string[]): void => {
  db.transaction((tx) => {
    ids.forEach((id, index) => {
      tx.update(provider)
        .set({ position: index + 1 })
        .where(eq(provider.id, id))
        .run()
    })
  })
}
