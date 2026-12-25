import type { Deps } from '../deps.ts'

import { limited } from './net.ts'

type Needs = Pick<Deps, 'fetch' | 'public_host' | 'config'>

const MAX_BYTES = 1_000_000

const WAIT_MS = 8000

const DOCUMENT_WAIT_MS = 4000

const HOST = /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/

const LINK = /^https?:\/\/[a-z0-9.-]{1,253}(:\d{1,5})?([/?#][^\s"'<>\\]{0,400})?$/i

const USER = /^[a-z0-9_]([a-z0-9_.-]{0,62}[a-z0-9_])?$/i

const ACTIVITY_TYPE = /^application\/(activity\+json|ld\+json)\b/i

const MOVED = new Set([301, 302, 307, 308])

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value.map((item: unknown) => item) : [])

const devHost = ({ config }: Pick<Deps, 'config'>): string | undefined =>
  config.dev_fediverse === undefined ? undefined : new URL(config.dev_fediverse).host

const baseOf = (deps: Pick<Deps, 'config'>, host: string): string =>
  devHost(deps) === host ? (deps.config.dev_fediverse ?? '') : `https://${host}`

export const knownHost = (deps: Pick<Deps, 'config'>, host: string): boolean =>
  HOST.test(host) || devHost(deps) === host

const reachable = async (deps: Needs, host: string): Promise<boolean> =>
  devHost(deps) === host || (HOST.test(host) && (await deps.public_host(host)))

export interface Place {
  host: string
  user: string | undefined
}

export const placeOf = (deps: Pick<Deps, 'config'>, typed: string): Place | undefined => {
  const given = typed.trim().toLowerCase().slice(0, 300)
  const address = /^https?:\/\//.test(given) ? URL.parse(given) : null
  const parts = (address === null ? given.replace(/^@/, '') : address.host).split('@')
  const host = (parts.at(-1) ?? '').replace(/\/.*$/, '')
  const user = parts.length === 2 && USER.test(parts[0] ?? '') ? parts[0] : undefined

  return parts.length <= 2 && knownHost(deps, host) ? { host, user } : undefined
}

interface Asked {
  wait_ms?: number
  accept?: string
  method?: string
  token?: string
  json?: unknown
  form?: Record<string, string>
  key?: string
}

interface Answer {
  status: number
  ok: boolean
  type: string
  location: string | null
  body: Record<string, unknown>
}

const parsed = (bytes: Buffer | undefined): Record<string, unknown> => {
  try {
    return bytes === undefined ? {} : record(JSON.parse(bytes.toString('utf8')))
  } catch {
    return {}
  }
}

const bodyOf = ({ json, form }: Asked): { type: string; body: string } | undefined => {
  if (json !== undefined) return { type: 'application/json', body: JSON.stringify(json) }

  return form === undefined
    ? undefined
    : { type: 'application/x-www-form-urlencoded', body: new URLSearchParams(form).toString() }
}

const call = async (
  deps: Needs,
  host: string,
  path: string,
  asked: Asked = {},
): Promise<Answer | undefined> => {
  if (!(await reachable(deps, host))) return undefined

  const sent = bodyOf(asked)

  try {
    const answered = await deps.fetch(`${baseOf(deps, host)}${path}`, {
      method: asked.method ?? 'GET',
      redirect: 'manual',
      headers: {
        accept: asked.accept ?? 'application/json',
        ...(asked.token === undefined ? {} : { authorization: `Bearer ${asked.token}` }),
        ...(sent === undefined ? {} : { 'content-type': sent.type }),
        ...(asked.key === undefined ? {} : { 'idempotency-key': asked.key }),
      },
      ...(sent === undefined ? {} : { body: sent.body }),
      signal: AbortSignal.timeout(asked.wait_ms ?? WAIT_MS),
    })

    return {
      status: answered.status,
      ok: answered.ok,
      type: answered.headers.get('content-type') ?? '',
      location: answered.headers.get('location'),
      body: parsed(await limited(answered.body, MAX_BYTES)),
    }
  } catch {
    return undefined
  }
}

const fingerOf = async (deps: Needs, host: string, account: string): Promise<Answer | undefined> => {
  const path = `/.well-known/webfinger?resource=${encodeURIComponent(`acct:${account}`)}`
  const found = await call(deps, host, path)
  const moved = found !== undefined && MOVED.has(found.status) ? URL.parse(found.location ?? '') : null

  return moved === null || moved.protocol !== 'https:' || !HOST.test(moved.host)
    ? found
    : call(deps, moved.host, `${moved.pathname}${moved.search}`)
}

export const serverOf = async (deps: Needs, place: Place): Promise<string> => {
  if (place.user === undefined) return place.host

  const found = await fingerOf(deps, place.host, `${place.user}@${place.host}`)
  const self = list(found?.body.links)
    .map(record)
    .find((link) => link.rel === 'self')
  const host = URL.parse(text(self?.href) ?? '')?.host

  return host !== undefined && knownHost(deps, host) ? host : place.host
}

export const handleAt = async (deps: Needs, host: string, domain: string, user: string): Promise<string> =>
  domain !== host && (await serverOf(deps, { host: domain, user })) === host
    ? `${user}@${domain}`
    : `${user}@${host}`

export interface App {
  client_id: string
  client_secret: string
  scopes: string
  domain: string
  max_characters: number
}

const scopesOf = async (deps: Needs, host: string): Promise<string> => {
  const found = await call(deps, host, '/.well-known/oauth-authorization-server')
  const known = list(found?.body.scopes_supported)

  return known.includes('profile') ? 'profile write:statuses' : 'read:accounts write:statuses'
}

const limitOf = (instance: Record<string, unknown>): number => {
  const most = record(record(instance.configuration).statuses).max_characters

  return typeof most === 'number' && most >= 100 ? Math.min(Math.floor(most), 5000) : 500
}

export const registerApp = async (
  deps: Needs,
  host: string,
  redirect_uri: string,
): Promise<App | undefined> => {
  const scopes = await scopesOf(deps, host)
  const made = await call(deps, host, '/api/v1/apps', {
    method: 'POST',
    json: { client_name: 'Oratorium', redirect_uris: redirect_uri, scopes, website: deps.config.public_url },
  })
  const client_id = text(made?.body.client_id)
  const client_secret = text(made?.body.client_secret)
  if (made?.ok !== true || client_id === null || client_secret === null) return undefined

  const instance = (await call(deps, host, '/api/v2/instance'))?.body ?? {}
  const domain = text(instance.domain)?.toLowerCase() ?? host

  return {
    client_id,
    client_secret,
    scopes,
    domain: HOST.test(domain) ? domain : host,
    max_characters: limitOf(instance),
  }
}

export const appAlive = async (deps: Needs, host: string, app: App): Promise<boolean | undefined> => {
  const granted = await call(deps, host, '/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'client_credentials',
      client_id: app.client_id,
      client_secret: app.client_secret,
      scope: app.scopes.split(' ')[0] ?? 'profile',
    },
  })
  if (granted === undefined || granted.status >= 500) return undefined

  return granted.status !== 401 && granted.body.error !== 'invalid_client'
}

export interface Attempt {
  state: string
  code_challenge: string
  redirect_uri: string
}

export const authorizeAt = (deps: Pick<Deps, 'config'>, host: string, app: App, attempt: Attempt): string => {
  const url = new URL(`${baseOf(deps, host)}/oauth/authorize`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', app.client_id)
  url.searchParams.set('redirect_uri', attempt.redirect_uri)
  url.searchParams.set('scope', app.scopes)
  url.searchParams.set('state', attempt.state)
  url.searchParams.set('code_challenge', attempt.code_challenge)
  url.searchParams.set('code_challenge_method', 'S256')

  return url.toString()
}

export interface Exchange {
  code: string
  code_verifier: string
  redirect_uri: string
}

export const tokenFor = async (
  deps: Needs,
  host: string,
  app: App,
  exchange: Exchange,
): Promise<string | undefined> => {
  const granted = await call(deps, host, '/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      code: exchange.code,
      redirect_uri: exchange.redirect_uri,
      client_id: app.client_id,
      client_secret: app.client_secret,
      code_verifier: exchange.code_verifier,
      scope: app.scopes,
    },
  })

  return granted?.ok === true ? (text(granted.body.access_token) ?? undefined) : undefined
}

export interface Actor {
  id: string
  username: string
  name: string | null
  url: string
  avatar_url: string | null
}

const actorOf = (found: Record<string, unknown>): Actor | undefined => {
  const id = text(found.id)
  const username = text(found.username)
  const url = text(found.url)

  return id === null ||
    id.length > 200 ||
    username === null ||
    !USER.test(username) ||
    url === null ||
    !LINK.test(url)
    ? undefined
    : {
        id,
        username,
        name: text(found.display_name),
        url,
        avatar_url: text(found.avatar_static) ?? text(found.avatar),
      }
}

export const whoAmI = async (deps: Needs, host: string, token: string): Promise<Actor | undefined> => {
  const found = await call(deps, host, '/api/v1/accounts/verify_credentials', { token })

  return found?.ok === true ? actorOf(found.body) : undefined
}

export const revoke = async (deps: Needs, host: string, app: App, token: string): Promise<void> => {
  await call(deps, host, '/oauth/revoke', {
    method: 'POST',
    form: { client_id: app.client_id, client_secret: app.client_secret, token },
  })
}

export interface Posted {
  id: string
  uri: string
  url: string
}

const postedOf = (found: Record<string, unknown>): Posted | undefined => {
  const id = text(found.id)
  const uri = text(found.uri)
  const url = [text(found.url), uri].find((value) => value !== null && LINK.test(value))

  return id === null ||
    id.length > 200 ||
    uri === null ||
    !LINK.test(uri) ||
    url === undefined ||
    url === null
    ? undefined
    : { id, uri, url }
}

export interface Draft {
  status: string
  language: string | null
  in_reply_to_id?: string | undefined
}

export type Sent = Posted | 'refused' | undefined

const ownOf = (host: string, posted: Posted | undefined): Sent => {
  if (posted === undefined) return undefined
  if (!sameHost(host, posted.uri)) return 'refused'

  return sameHost(host, posted.url) ? posted : { ...posted, url: posted.uri }
}

const sentOf = (host: string, answered: Answer | undefined): Sent => {
  if (answered === undefined) return undefined
  if (answered.ok) return ownOf(host, postedOf(answered.body))

  return answered.status >= 400 && answered.status < 500 && answered.status !== 429 ? 'refused' : undefined
}

const spokenIn = ({ language }: Pick<Draft, 'language'>): { language?: string } =>
  language === null ? {} : { language }

export const postStatus = async (
  deps: Needs,
  host: string,
  token: string,
  draft: Draft,
  key: string,
): Promise<Sent> =>
  sentOf(
    host,
    await call(deps, host, '/api/v1/statuses', {
      method: 'POST',
      token,
      key,
      json: {
        status: draft.status,
        visibility: 'public',
        ...spokenIn(draft),
        ...(draft.in_reply_to_id === undefined ? {} : { in_reply_to_id: draft.in_reply_to_id }),
      },
    }),
  )

export const editStatus = async (
  deps: Needs,
  host: string,
  token: string,
  id: string,
  draft: Pick<Draft, 'status' | 'language'>,
): Promise<Sent> =>
  sentOf(
    host,
    await call(deps, host, `/api/v1/statuses/${encodeURIComponent(id)}`, {
      method: 'PUT',
      token,
      json: { status: draft.status, ...spokenIn(draft) },
    }),
  )

export const deleteStatus = async (deps: Needs, host: string, token: string, id: string): Promise<void> => {
  await call(deps, host, `/api/v1/statuses/${encodeURIComponent(id)}`, { method: 'DELETE', token })
}

export interface Reply {
  id: string
  uri: string
  url: string
  content: string
  created_at: string
  edited_at: string | null
  actor: Actor
  handle: string
}

const stampOf = (value: unknown): string | null => {
  const at = Date.parse(text(value)?.slice(0, 40) ?? '')

  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

const handleOf = (acct: string, home: string): string => (acct.includes('@') ? acct : `${acct}@${home}`)

const replyOf = (found: Record<string, unknown>, home: string): Reply[] => {
  const posted = postedOf(found)
  const actor = actorOf(record(found.account))
  const acct = text(record(found.account).acct)
  const created = Date.parse(text(found.created_at) ?? '')
  const open = found.visibility === 'public' || found.visibility === 'unlisted'
  if (posted === undefined || actor === undefined || acct === null || Number.isNaN(created) || !open) {
    return []
  }

  const warning = text(found.spoiler_text)
  const content = typeof found.content === 'string' ? found.content : ''

  return [
    {
      ...posted,
      url: hostOf(posted.url) === hostOf(posted.uri) ? posted.url : posted.uri,
      content: warning === null ? content : `<p>${warning.replaceAll('<', '&lt;')}</p>${content}`,
      created_at: new Date(created).toISOString(),
      edited_at: stampOf(found.edited_at),
      actor,
      handle: handleOf(acct, home).slice(0, 320),
    },
  ]
}

export const repliesTo = async (
  deps: Needs,
  host: string,
  home: string,
  id: string,
): Promise<Reply[] | 'gone' | undefined> => {
  const found = await call(deps, host, `/api/v1/statuses/${encodeURIComponent(id)}/context`)
  if (found === undefined) return undefined
  if (found.status === 404 || found.status === 410) return 'gone'

  return found.ok ? list(found.body.descendants).flatMap((item) => replyOf(record(item), home)) : undefined
}

export const statusGone = async (deps: Needs, host: string, id: string): Promise<boolean> => {
  const found = await call(deps, host, `/api/v1/statuses/${encodeURIComponent(id)}`)

  return found?.status === 404 || found?.status === 410
}

const ACTIVITY =
  'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"'

const hostOf = (address: string): string | undefined => URL.parse(address)?.host

const idOf = (value: unknown): string | null => {
  const first: unknown = Array.isArray(value) ? value[0] : value

  return text(first) ?? text(record(first).id)
}

const askDocument = async (deps: Needs, address: string): Promise<Answer | undefined> => {
  const url = LINK.test(address) ? URL.parse(address) : null

  return url === null
    ? undefined
    : call(deps, url.host, `${url.pathname}${url.search}`, { accept: ACTIVITY, wait_ms: DOCUMENT_WAIT_MS })
}

const refusing = (found: Answer | undefined): boolean => found?.status === 401 || found?.status === 403

const documentAt = async (
  deps: Needs,
  address: string,
): Promise<Record<string, unknown> | 'refused' | undefined> => {
  const found = await askDocument(deps, address)
  if (refusing(found)) return 'refused'

  return found?.ok === true && ACTIVITY_TYPE.test(found.type) && found.body.id === address
    ? found.body
    : undefined
}

export interface Original {
  content: string
  url: string
  actor: string
  in_reply_to: string | null
}

const STATUS_ID = /^[a-z0-9]{1,64}$/i

const apiPlace = (uri: string): { host: string; id: string } | undefined => {
  const url = LINK.test(uri) ? URL.parse(uri) : null
  const id = url?.pathname.split('/').at(-1) ?? ''

  return url === null || !STATUS_ID.test(id) ? undefined : { host: url.host, id }
}

const pageOf = (uri: string, page: string | null): string =>
  page !== null && LINK.test(page) && hostOf(page) === hostOf(uri) ? page : uri

export const originalGone = async (deps: Needs, uri: string): Promise<boolean> => {
  const found = await askDocument(deps, uri)
  if (!refusing(found)) return found?.status === 404 || found?.status === 410

  const place = apiPlace(uri)
  const status =
    place === undefined ? undefined : await call(deps, place.host, `/api/v1/statuses/${place.id}`)

  return status?.status === 404 && status.body.error === 'Record not found'
}

export const originalOf = async (deps: Needs, uri: string): Promise<Original | 'refused' | undefined> => {
  const found = await documentAt(deps, uri)
  if (found === 'refused') return found

  const actor = idOf(found?.attributedTo)

  return found === undefined || actor === null || !LINK.test(actor) || hostOf(actor) !== hostOf(uri)
    ? undefined
    : {
        content: typeof found.content === 'string' ? found.content : '',
        url: pageOf(uri, idOf(found.url)),
        actor,
        in_reply_to: idOf(found.inReplyTo),
      }
}

export interface Told {
  content: string
  url: string
  actor: Actor
  in_reply_to: string | null
}

export const toldBy = async (deps: Needs, uri: string): Promise<Told | undefined> => {
  const place = apiPlace(uri)
  if (place === undefined) return undefined

  const path = `/api/v1/statuses/${place.id}`
  const [status, context] = await Promise.all([
    call(deps, place.host, path, { wait_ms: DOCUMENT_WAIT_MS }),
    call(deps, place.host, `${path}/context`, { wait_ms: DOCUMENT_WAIT_MS }),
  ])
  const found =
    status?.ok === true && status.body.uri === uri ? replyOf(status.body, place.host)[0] : undefined
  if (found === undefined || !sameHost(place.host, found.actor.url)) return undefined

  const above = text(status?.body.in_reply_to_id)
  const parent = list(context?.body.ancestors)
    .map(record)
    .find((item) => above !== null && item.id === above)

  return { content: found.content, url: found.url, actor: found.actor, in_reply_to: text(parent?.uri) }
}

export const actorAt = async (deps: Needs, id: string): Promise<Actor | 'refused' | undefined> => {
  const found = await documentAt(deps, id)
  if (found === 'refused') return found

  const username = text(found?.preferredUsername)
  const page = idOf(found?.url)

  return found === undefined || username === null || !USER.test(username)
    ? undefined
    : {
        id,
        username,
        name: text(found.name),
        url: pageOf(id, page),
        avatar_url: text(record(found.icon).url),
      }
}

export const sameHost = (host: string, ...addresses: string[]): boolean =>
  addresses.every((address) => hostOf(address) === host)
