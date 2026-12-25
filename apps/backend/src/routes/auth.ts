import type { Session } from '@oratorium/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import { loginClaimSchema, loginStartSchema } from '@oratorium/shared/schemas'
import { eq, inArray, lt } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'

import type { Deps } from '../deps.ts'
import type { Account, Profile } from '../services/accounts.ts'
import type { Awaited } from '../services/fediverse.ts'
import type { ProviderRow } from '../services/providers.ts'

import { countOf } from '../db/count.ts'
import { login } from '../db/schema.ts'
import { bodyOf, fail, sameText, setupTokenOk, textOf, viewerOf } from '../http.ts'
import { confirmPage, devPage, donePage, failedPage, loginPage, onwardPage, serverPage } from '../pages.ts'
import {
  accountOf,
  adminExists,
  attach,
  issueSession,
  makeAdmin,
  ownerOf,
  signInWith,
  toMe,
} from '../services/accounts.ts'
import { appFor, appOf, handBack, saveLink } from '../services/fediverse.ts'
import { authorizeUrl, fetchProfile } from '../services/idp.ts'
import { storeAvatar } from '../services/images.ts'
import { authorizeAt, handleAt, placeOf, serverOf, tokenFor, whoAmI } from '../services/mastodon.ts'
import { addressKey, createPace } from '../services/pace.ts'
import { publicProviders, redirectUri, usableProvider } from '../services/providers.ts'
import { siteOf } from '../services/sites.ts'
import { digestOf, mintToken } from '../tokens.ts'

const LIFETIME_MS = 15 * 60_000

const MAX_OPEN = 5000

const STARTS_A_MINUTE = 60

const TRIES_A_SIGN_IN = 8

const NEW_SERVERS_AN_HOUR = 5

const LOOKUPS_AN_HOUR = 30

const ALL_NEW_SERVERS_AN_HOUR = 60

const HOUR_MS = 3_600_000

const TAKEN = 'That account is already used by someone else here. Sign in with it instead.'

const TOO_MANY = 'Too many tries for this sign-in. Close this window and start again.'

const DONE_SCRIPT = `(function () {
  var data = document.getElementById('handover').dataset
  if (window.opener) {
    window.opener.postMessage({ oratorium: data.pass }, data.origin)
    setTimeout(function () { window.close() }, 400)
  } else if (data.return) {
    location.replace(data.return + '#oratorium-pass=' + data.pass)
  }
})()
`

type LoginRow = typeof login.$inferSelect

interface Link {
  label: string
  host: string
  token: string
  save: (accountId: string) => void
  drop: () => void
}

interface Linked extends Link {
  subject: string
}

export interface Holding {
  linked: Linked
  nonce_hash: string
  at: number
  agreed: boolean
}

export type Connecting = Map<string, Holding>

export const awaitedIn =
  (connecting: Connecting): Awaited =>
  (host, token) =>
    [...connecting.values()].some(({ linked }) => linked.host === host && linked.token === token)

const NO_LINK: Link = { label: '', host: '', token: '', save: () => undefined, drop: () => undefined }

const REFUSALS = { sign_in: 401, expired: 410, taken: 409 } as const

const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')

export const registerAuthRoutes = (app: FastifyInstance, deps: Deps, connecting: Connecting): void => {
  const { db, config, now } = deps
  const mayStart = createPace(STARTS_A_MINUTE)
  const mayTry = createPace(TRIES_A_SIGN_IN, LIFETIME_MS)
  const mayAddServer = createPace(NEW_SERVERS_AN_HOUR, HOUR_MS)
  const mayAddAnyServer = createPace(ALL_NEW_SERVERS_AN_HOUR, HOUR_MS)
  const mayLookUp = createPace(LOOKUPS_AN_HOUR, HOUR_MS)
  const awaited = awaitedIn(connecting)

  const show = (reply: FastifyReply, status: number, body: string): FastifyReply =>
    reply
      .code(status)
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header(
        'content-security-policy',
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'",
      )
      .send(body)

  const returnFor = (origin: string, wanted: string | undefined): string | null => {
    const back = wanted === undefined ? undefined : new URL(wanted)

    return back === undefined || back.origin !== origin ? null : back.origin + back.pathname
  }

  const makeRoom = (at: Date): void => {
    db.delete(login)
      .where(lt(login.created_at, new Date(at.getTime() - LIFETIME_MS).toISOString()))
      .run()

    const extra = countOf(db, login, undefined) - MAX_OPEN + 1
    if (extra <= 0) return

    const oldest = db.select({ state: login.state }).from(login).orderBy(login.created_at).limit(extra).all()
    db.delete(login)
      .where(
        inArray(
          login.state,
          oldest.map((row) => row.state),
        ),
      )
      .run()
  }

  const pending = (state: string | undefined): LoginRow | undefined => {
    if (state === undefined) return undefined

    const row = db.select().from(login).where(eq(login.state, state)).get()
    const fresh = row !== undefined && Date.parse(row.created_at) > now().getTime() - LIFETIME_MS

    return fresh && row.account_id === null ? row : undefined
  }

  const handOver = (reply: FastifyReply, row: LoginRow, accountId: string): FastifyReply => {
    const { token: code, token_hash: code_hash } = mintToken()
    db.update(login).set({ account_id: accountId, code_hash }).where(eq(login.state, row.state)).run()

    return show(
      reply,
      200,
      donePage({ state: row.state, code, origin: row.origin, return_url: row.return_url }),
    )
  }

  const letGo = (at: number): void => {
    for (const [state, held] of connecting) {
      if (held.at > at - LIFETIME_MS && connecting.size <= MAX_OPEN) continue

      connecting.delete(state)
      held.linked.drop()
    }
  }

  const hold = (reply: FastifyReply, row: LoginRow, accountId: string, linked: Linked): FastifyReply => {
    const owner = ownerOf(db, row.provider_id, linked.subject)
    const person = accountOf(db, accountId)
    if (pending(row.state) === undefined) {
      linked.drop()

      return show(reply, 400, failedPage('This sign-in link has run out.'))
    }
    if (person === undefined || (owner !== undefined && owner !== accountId)) {
      linked.drop()

      return show(reply, 409, failedPage(TAKEN))
    }

    const at = now().getTime()
    const { token: nonce, token_hash: nonce_hash } = mintToken()
    const earlier = connecting.get(row.state)
    letGo(at)
    connecting.set(row.state, { linked, nonce_hash, at, agreed: false })
    earlier?.linked.drop()

    return show(
      reply,
      200,
      confirmPage({
        state: row.state,
        nonce,
        account: linked.label,
        person: person.display_name,
        host: new URL(row.origin).host,
      }),
    )
  }

  const finish = (
    reply: FastifyReply,
    row: LoginRow,
    profile: Profile,
    link: Link = NO_LINK,
  ): FastifyReply => {
    if (row.connect_account_id !== null) {
      return hold(reply, row, row.connect_account_id, {
        ...link,
        subject: profile.subject,
        label: link.label || (profile.name ?? 'this account'),
      })
    }

    const account = signInWith(deps, row.provider_id, profile)

    link.save(account.id)
    if (row.setup && !adminExists(db)) makeAdmin(deps, account.id)
    if (profile.avatar_url !== null && account.avatar_at === null) {
      void storeAvatar(deps, account.id, profile.avatar_url)
    }

    return handOver(reply, row, account.id)
  }

  const connected = (request: FastifyRequest, row: LoginRow): 'sign_in' | 'expired' | 'taken' | undefined => {
    if (row.connect_account_id === null) return undefined

    const held = connecting.get(row.state)
    connecting.delete(row.state)
    if (held === undefined) return 'expired'

    const mine = held.agreed && viewerOf(request, deps)?.id === row.connect_account_id
    const done = mine && attach(deps, row.connect_account_id, row.provider_id, held.linked.subject)
    if (done === false || done === undefined) {
      held.linked.drop()

      return mine ? 'taken' : 'sign_in'
    }

    held.linked.save(row.connect_account_id)

    return undefined
  }

  const connectorOf = (request: FastifyRequest, connect: boolean): Account | 'refused' | undefined => {
    if (!connect) return undefined

    const viewer = viewerOf(request, deps)

    return viewer === undefined || viewer.blocked_at !== null ? 'refused' : viewer
  }

  app.get('/auth/done.js', (_request, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(DONE_SCRIPT),
  )

  app.post('/api/auth/tickets', (request, reply) => {
    const input = bodyOf(loginStartSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    const origin = request.headers.origin ?? config.origin
    const row = input.site_id === null ? undefined : siteOf(db, input.site_id)
    if (origin !== config.origin && row?.origins.includes(origin) !== true) return fail(reply, 403, 'origin')

    const viewer = connectorOf(request, input.connect)
    if (viewer === 'refused') return fail(reply, 401, 'sign_in')

    const at = now()
    if (!mayStart(addressKey(request.ip), at.getTime())) return fail(reply, 429, 'rate')

    makeRoom(at)
    letGo(at.getTime())
    const { token: ticket, token_hash: ticket_hash } = mintToken()
    const state = mintToken().token

    db.insert(login)
      .values({
        state,
        ticket_hash,
        provider_id: '',
        code_verifier: randomBytes(32).toString('base64url'),
        origin,
        site_id: row?.id ?? null,
        setup: setupTokenOk(deps, input.setup_token),
        return_url: returnFor(origin, input.return_url),
        connect_account_id: viewer?.id ?? null,
        created_at: at.toISOString(),
      })
      .run()

    return reply.code(201).send({ ticket, state })
  })

  app.get<{ Querystring: { state?: string } }>('/auth/login', (request, reply) => {
    const row = pending(textOf(request.query.state))
    if (row === undefined) return show(reply, 400, failedPage('This sign-in link has run out.'))

    return show(
      reply,
      200,
      loginPage({
        state: row.state,
        site_name: row.site_id === null ? undefined : siteOf(db, row.site_id)?.name,
        host: new URL(row.origin).host,
        providers: publicProviders(deps),
      }),
    )
  })

  const startMastodon = async (
    request: FastifyRequest,
    reply: FastifyReply,
    row: LoginRow,
    chosen: ProviderRow,
    typed: string | undefined,
  ): Promise<FastifyReply> => {
    const ask = (problem?: string): FastifyReply =>
      show(
        reply,
        problem === undefined ? 200 : 400,
        serverPage({
          state: row.state,
          provider: { id: chosen.id, kind: chosen.kind, label: chosen.label },
          problem,
        }),
      )
    if (typed === undefined) return ask()

    const place = placeOf(deps, typed)
    if (place === undefined) return ask('That does not look like a server name. Try mastodon.social.')

    if (place.user !== undefined && !mayLookUp(addressKey(request.ip), now().getTime())) {
      return ask('Too many tries for now. Type only the server name, or try again in an hour.')
    }

    const host = await serverOf(deps, place)
    const redirect_uri = redirectUri(deps, chosen.id)
    const at = now().getTime()
    if (
      appOf(db, host, redirect_uri) === undefined &&
      !(mayAddServer(addressKey(request.ip), at) && mayAddAnyServer('all', at))
    ) {
      return ask('Too many new servers for now. Try again in an hour.')
    }

    const registered = await appFor(deps, host, redirect_uri)
    if (registered === undefined) return ask(`${host} did not answer the way a Mastodon server does.`)

    db.update(login).set({ provider_id: chosen.id, server: host }).where(eq(login.state, row.state)).run()

    return show(
      reply,
      200,
      onwardPage(
        host,
        authorizeAt(deps, host, registered, {
          state: row.state,
          code_challenge: challengeOf(row.code_verifier),
          redirect_uri,
        }),
      ),
    )
  }

  const finishMastodon = async (
    reply: FastifyReply,
    row: LoginRow,
    chosen: ProviderRow,
    code: string,
  ): Promise<FastifyReply> => {
    const redirect_uri = redirectUri(deps, chosen.id)
    const registered = row.server === null ? undefined : appOf(db, row.server, redirect_uri)
    const token =
      registered === undefined
        ? undefined
        : await tokenFor(deps, registered.host, registered, {
            code,
            code_verifier: row.code_verifier,
            redirect_uri,
          })
    const actor =
      registered === undefined || token === undefined ? undefined : await whoAmI(deps, registered.host, token)
    if (registered === undefined || token === undefined || actor === undefined) {
      return show(reply, 502, failedPage(`${chosen.label} did not confirm who you are.`))
    }

    const handle = await handleAt(deps, registered.host, registered.domain, actor.username)

    return finish(
      reply,
      row,
      {
        subject: `${registered.host}:${actor.id}`,
        name: actor.name ?? actor.username,
        email: null,
        avatar_url: actor.avatar_url,
      },
      {
        label: `@${handle}`,
        host: registered.host,
        token,
        save: (accountId) => saveLink(deps, accountId, registered, actor, token, handle, awaited),
        drop: () => void handBack(deps, registered.host, token, awaited),
      },
    )
  }

  app.post<{ Params: { provider: string }; Body: { state?: string; server?: string } | undefined }>(
    '/auth/start/:provider',
    async (request, reply) => {
      const row = pending(textOf(request.body?.state))
      const chosen = usableProvider(deps, request.params.provider)
      if (row === undefined || chosen?.kind !== 'mastodon') {
        return show(reply, 400, failedPage('This sign-in link has run out.'))
      }
      if (!mayTry(row.state, now().getTime())) return show(reply, 429, failedPage(TOO_MANY))

      return startMastodon(request, reply, row, chosen, textOf(request.body?.server) ?? '')
    },
  )

  app.get<{ Params: { provider: string }; Querystring: { state?: string } }>(
    '/auth/start/:provider',
    async (request, reply) => {
      const row = pending(textOf(request.query.state))
      if (row === undefined) return show(reply, 400, failedPage('This sign-in link has run out.'))
      if (!mayTry(row.state, now().getTime())) return show(reply, 429, failedPage(TOO_MANY))

      const chosen = usableProvider(deps, request.params.provider)
      if (chosen === undefined) {
        return show(reply, 404, failedPage('That sign-in provider is not offered here.'))
      }

      if (chosen.kind === 'mastodon') {
        return startMastodon(request, reply, row, chosen, undefined)
      }

      db.update(login).set({ provider_id: chosen.id }).where(eq(login.state, row.state)).run()

      if (chosen.kind === 'dev') return reply.redirect(`/auth/dev?state=${encodeURIComponent(row.state)}`)

      const target = await authorizeUrl(deps, chosen, {
        state: row.state,
        code_challenge: challengeOf(row.code_verifier),
        redirect_uri: redirectUri(deps, chosen.id),
      })

      return target === undefined
        ? show(reply, 502, failedPage(`${chosen.label} did not answer. Try again in a moment.`))
        : reply.redirect(target)
    },
  )

  app.get<{ Params: { provider: string }; Querystring: { state?: string; code?: string; error?: string } }>(
    '/auth/:provider/callback',
    async (request, reply) => {
      const row = pending(textOf(request.query.state))
      const chosen = usableProvider(deps, request.params.provider)
      const code = textOf(request.query.code)
      if (row !== undefined && !mayTry(row.state, now().getTime())) {
        return show(reply, 429, failedPage(TOO_MANY))
      }

      if (
        row === undefined ||
        chosen === undefined ||
        row.provider_id !== chosen.id ||
        chosen.kind === 'dev'
      ) {
        return show(reply, 400, failedPage('This sign-in link has run out.'))
      }
      if (code === undefined) return show(reply, 400, failedPage(`${chosen.label} did not sign you in.`))
      if (chosen.kind === 'mastodon') return finishMastodon(reply, row, chosen, code)

      const profile = await fetchProfile(deps, chosen, {
        code,
        code_verifier: row.code_verifier,
        redirect_uri: redirectUri(deps, chosen.id),
      })

      return profile === undefined
        ? show(reply, 502, failedPage(`${chosen.label} did not confirm who you are.`))
        : finish(reply, row, profile)
    },
  )

  app.post<{ Body: { state?: string; nonce?: string; choice?: string } | undefined }>(
    '/auth/connect',
    (request, reply) => {
      const row = pending(textOf(request.body?.state))
      const held = row === undefined ? undefined : connecting.get(row.state)
      const nonce = textOf(request.body?.nonce)
      if (
        row?.connect_account_id === null ||
        row === undefined ||
        held === undefined ||
        nonce === undefined ||
        !sameText(digestOf(nonce), held.nonce_hash)
      ) {
        return show(reply, 400, failedPage('This sign-in link has run out.'))
      }

      if (request.body?.choice === 'yes') {
        held.agreed = true

        return handOver(reply, row, row.connect_account_id)
      }

      connecting.delete(row.state)
      held.linked.drop()
      db.delete(login).where(eq(login.state, row.state)).run()

      return show(reply, 200, failedPage('Nothing was connected.'))
    },
  )

  app.get<{ Querystring: { state?: string } }>('/auth/dev', (request, reply) => {
    const row = pending(textOf(request.query.state))

    return row === undefined || !config.dev_login
      ? show(reply, 400, failedPage('This sign-in link has run out.'))
      : show(reply, 200, devPage(row.state))
  })

  app.post<{ Body: { state?: string; name?: string } | undefined }>('/auth/dev', (request, reply) => {
    const row = pending(textOf(request.body?.state))
    const name = textOf(request.body?.name)?.trim().slice(0, 60)
    const chosen = row === undefined ? undefined : usableProvider(deps, row.provider_id)

    if (row === undefined || name === undefined || name === '' || chosen?.kind !== 'dev') {
      return show(reply, 400, failedPage('This sign-in link has run out.'))
    }

    const slug = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')

    return finish(reply, row, { subject: slug, name, email: `${slug}@example.test`, avatar_url: null })
  })

  app.post('/api/auth/claim', (request, reply) => {
    const input = bodyOf(loginClaimSchema, request)
    if (input === undefined) return fail(reply, 400, 'invalid')

    const row = db
      .select()
      .from(login)
      .where(eq(login.ticket_hash, digestOf(input.ticket)))
      .get()
    const fresh = row !== undefined && Date.parse(row.created_at) > now().getTime() - LIFETIME_MS
    if (row === undefined || !fresh || (request.headers.origin ?? row.origin) !== row.origin) {
      return fail(reply, 404, 'not_found')
    }
    if (row.account_id === null || row.code_hash === null) return reply.code(202).send({ pending: true })
    if (!sameText(digestOf(input.code), row.code_hash)) return fail(reply, 403, 'invalid')

    db.delete(login).where(eq(login.state, row.state)).run()
    const refused = connected(request, row)
    if (refused !== undefined) return fail(reply, REFUSALS[refused], refused)

    const signed = accountOf(db, row.account_id)
    if (signed === undefined) return fail(reply, 404, 'not_found')

    const session: Session = { token: issueSession(deps, signed.id, row.origin), me: toMe(deps, signed) }

    return reply.header('cache-control', 'no-store').send(session)
  })
}
