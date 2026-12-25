import type { provider } from '../db/schema.ts'
import type { Deps } from '../deps.ts'
import type { Profile } from './accounts.ts'

type Provider = typeof provider.$inferSelect

type Needs = Pick<Deps, 'fetch'>

interface Endpoints {
  authorize: string
  token: string
  userinfo: string
  scopes: string
  pkce: boolean
}

const FACEBOOK = 'v23.0'

const facebook: Endpoints = {
  authorize: `https://www.facebook.com/${FACEBOOK}/dialog/oauth`,
  token: `https://graph.facebook.com/${FACEBOOK}/oauth/access_token`,
  userinfo: `https://graph.facebook.com/${FACEBOOK}/me?fields=id,name,email,picture.type(large)`,
  scopes: 'public_profile email',
  pkce: false,
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {}

const json = async (answered: Response): Promise<Record<string, unknown>> =>
  record(await answered.json().catch(() => undefined))

export const discover = async ({ fetch }: Needs, issuer: string): Promise<Endpoints | undefined> => {
  try {
    const answered = await fetch(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(8000),
    })
    if (!answered.ok) return undefined

    const found = await json(answered)
    const authorize = text(found.authorization_endpoint)
    const token = text(found.token_endpoint)
    const userinfo = text(found.userinfo_endpoint)

    return authorize === null || token === null || userinfo === null
      ? undefined
      : { authorize, token, userinfo, scopes: 'openid profile email', pkce: true }
  } catch {
    return undefined
  }
}

const endpointsOf = async (deps: Needs, row: Provider): Promise<Endpoints | undefined> => {
  if (row.kind === 'facebook') return facebook
  if (row.kind === 'oidc' && row.issuer !== null) return discover(deps, row.issuer)

  return undefined
}

export interface Attempt {
  state: string
  code_challenge: string
  redirect_uri: string
}

export const authorizeUrl = async (
  deps: Needs,
  row: Provider,
  attempt: Attempt,
): Promise<string | undefined> => {
  const endpoints = await endpointsOf(deps, row)
  if (endpoints === undefined) return undefined

  const url = new URL(endpoints.authorize)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', row.client_id)
  url.searchParams.set('redirect_uri', attempt.redirect_uri)
  url.searchParams.set('scope', row.scopes === '' ? endpoints.scopes : row.scopes)
  url.searchParams.set('state', attempt.state)
  if (endpoints.pkce) {
    url.searchParams.set('code_challenge', attempt.code_challenge)
    url.searchParams.set('code_challenge_method', 'S256')
  }

  return url.toString()
}

const verified = (claims: Record<string, unknown>): boolean =>
  claims.email_verified === undefined || claims.email_verified === true || claims.email_verified === 'true'

const profileOf = (row: Provider, claims: Record<string, unknown>): Profile | undefined => {
  const subject = text(row.kind === 'facebook' ? claims.id : claims.sub)
  if (subject === null) return undefined

  const picture = row.kind === 'facebook' ? record(record(claims.picture).data).url : claims.picture

  return {
    subject,
    name: text(claims.name) ?? text(claims.preferred_username),
    email: verified(claims) ? (text(claims.email)?.toLowerCase() ?? null) : null,
    avatar_url: text(picture),
  }
}

export interface Exchange {
  code: string
  code_verifier: string
  redirect_uri: string
}

export const fetchProfile = async (
  deps: Needs,
  row: Provider,
  exchange: Exchange,
): Promise<Profile | undefined> => {
  const endpoints = await endpointsOf(deps, row)
  if (endpoints === undefined) return undefined

  try {
    const granted = await deps.fetch(endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: exchange.code,
        redirect_uri: exchange.redirect_uri,
        client_id: row.client_id,
        client_secret: row.client_secret,
        ...(endpoints.pkce ? { code_verifier: exchange.code_verifier } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const access = granted.ok ? text((await json(granted)).access_token) : null
    if (access === null) return undefined

    const answered = await deps.fetch(endpoints.userinfo, {
      headers: { authorization: `Bearer ${access}`, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })

    return answered.ok ? profileOf(row, await json(answered)) : undefined
  } catch {
    return undefined
  }
}
