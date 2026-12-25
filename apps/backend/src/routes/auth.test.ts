import type { AdminMe, Session } from '@oratorium/shared'

import { describe, expect, test } from 'vitest'

import { countOf } from '../db/count.ts'
import { login } from '../db/schema.ts'
import { signInWith } from '../services/accounts.ts'
import { HOST, testApp } from '../testing/harness.ts'

const OWN = 'https://comments.example.org'

const ISSUER = 'https://id.example.org'

const answer = (body: unknown) => Promise.resolve(Response.json(body))

const fakeProvider =
  (seen: { token?: URLSearchParams }): typeof fetch =>
  (input, init) => {
    const url = String(input instanceof Request ? input.url : input)

    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return answer({
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
      })
    }
    if (url === `${ISSUER}/token`) {
      seen.token = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams()

      return answer({ access_token: 'access' })
    }
    if (url === `${ISSUER}/userinfo`) {
      return answer({ sub: 'u1', name: 'Anna Berg', email: 'Anna@Example.org', email_verified: true })
    }

    return Promise.reject(new Error(`unexpected request to ${url}`))
  }

const passOf = (body: string): { code: string; origin: string; back: string } => {
  const [, code = ''] = (/data-pass="([^"]+)"/.exec(body)?.[1] ?? '').split('.')

  return {
    code,
    origin: /data-origin="([^"]*)"/.exec(body)?.[1] ?? '',
    back: /data-return="([^"]*)"/.exec(body)?.[1] ?? '',
  }
}

const withProvider = async () => {
  const seen: { token?: URLSearchParams } = {}
  const made = testApp({ fetch: fakeProvider(seen) })
  const setupHeaders = { 'x-setup-token': 'setup-token' }

  await made.app.inject({
    method: 'POST',
    url: '/api/admin/providers',
    headers: setupHeaders,
    payload: {
      id: 'home',
      kind: 'oidc',
      label: 'Home SSO',
      issuer: ISSUER,
      client_id: 'cid',
      client_secret: 'shh',
    },
  })
  await made.app.inject({
    method: 'POST',
    url: '/api/admin/sites',
    headers: setupHeaders,
    payload: { id: 'blog', name: 'Field notes', origins: [HOST], moderation: 'open', notify: 'none' },
  })

  return { ...made, seen }
}

describe('signing in', () => {
  test('goes through the provider and hands the session to the page that asked', async () => {
    const { app, seen } = await withProvider()

    const ticketed = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog', return_url: `${HOST}/post-1?x=1#comments` },
    })
    expect(ticketed.statusCode).toBe(201)
    const { ticket, state } = ticketed.json<{ ticket: string; state: string }>()

    const chooser = await app.inject({ url: `/auth/login?state=${state}` })
    expect(chooser.body).toMatch(/Continue with\s+Home SSO/)
    expect(chooser.body).toContain('Field notes')

    const waiting = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket, code: 'a-code-nobody-was-given' },
    })
    expect(waiting.statusCode).toBe(202)

    const started = await app.inject({ url: `/auth/start/home?state=${state}` })
    const target = new URL(String(started.headers.location))
    expect(`${target.origin}${target.pathname}`).toBe(`${ISSUER}/authorize`)
    expect(target.searchParams.get('redirect_uri')).toBe(`${OWN}/auth/home/callback`)
    expect(target.searchParams.get('code_challenge_method')).toBe('S256')
    expect(target.searchParams.get('state')).toBe(state)

    const back = await app.inject({ url: `/auth/home/callback?state=${state}&code=the-code` })
    expect(back.statusCode).toBe(200)
    expect(back.body).toContain('You are signed in')
    expect(seen.token?.get('code')).toBe('the-code')
    expect(seen.token?.get('code_verifier')).toBeTruthy()

    const pass = passOf(back.body)
    expect(pass.origin).toBe(HOST)
    expect(pass.back).toBe(`${HOST}/post-1`)

    const elsewhere = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: 'https://elsewhere.example' },
      payload: { ticket, code: pass.code },
    })
    expect(elsewhere.statusCode).toBe(404)

    const guessed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket, code: 'a-code-nobody-was-given' },
    })
    expect(guessed.statusCode).toBe(403)

    const claimed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket, code: pass.code },
    })
    const session = claimed.json<Session>()
    expect(session.me).toMatchObject({ name: 'Anna Berg', role: 'user' })

    const again = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket, code: pass.code },
    })
    expect(again.statusCode).toBe(404)

    const headers = { authorization: `Bearer ${session.token}` }
    const onHost = await app.inject({
      url: '/api/sites/blog/thread?page=p',
      headers: { ...headers, origin: HOST },
    })
    expect(onHost.json<{ me: unknown }>().me).not.toBeNull()

    const replayed = await app.inject({ url: `/auth/home/callback?state=${state}&code=the-code` })
    expect(replayed.statusCode).toBe(400)
  })

  test('a ticket alone is not enough: the code only reaches the page the sign-in was for', async () => {
    const { app } = await withProvider()
    const lure = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      payload: { return_url: 'https://elsewhere.example/catch' },
    })
    const { ticket, state } = lure.json<{ ticket: string; state: string }>()

    await app.inject({ url: `/auth/start/home?state=${state}` })
    const back = await app.inject({ url: `/auth/home/callback?state=${state}&code=c` })
    const pass = passOf(back.body)
    expect(pass.origin).toBe(OWN)
    expect(pass.back).toBe('')

    const withoutCode = await app.inject({ method: 'POST', url: '/api/auth/claim', payload: { ticket } })
    expect(withoutCode.statusCode).toBe(400)

    const guessed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      payload: { ticket, code: 'x'.repeat(43) },
    })
    expect(guessed.statusCode).toBe(403)
  })

  test('refuses to start for a page the site does not list', async () => {
    const { app } = await withProvider()

    const refused = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: 'https://elsewhere.example' },
      payload: { site_id: 'blog' },
    })
    expect(refused.statusCode).toBe(403)
  })

  test('the first person to sign in with the setup token becomes the admin', async () => {
    const { app } = await withProvider()
    const signIn = async (setup_token: string | undefined) => {
      const { ticket, state } = (
        await app.inject({ method: 'POST', url: '/api/auth/tickets', payload: { setup_token } })
      ).json<{ ticket: string; state: string }>()
      await app.inject({ url: `/auth/start/home?state=${state}` })
      const back = await app.inject({ url: `/auth/home/callback?state=${state}&code=c` })

      return (
        await app.inject({
          method: 'POST',
          url: '/api/auth/claim',
          payload: { ticket, code: passOf(back.body).code },
        })
      ).json<Session>()
    }

    expect((await signIn('wrong')).me.role).toBe('user')

    const admin = await signIn('setup-token')
    expect(admin.me.role).toBe('admin')

    const me = await app.inject({ url: '/api/admin/me', headers: { authorization: `Bearer ${admin.token}` } })
    expect(me.json<AdminMe>()).toMatchObject({ setup_open: false, me: { role: 'admin' } })
    expect(
      (await app.inject({ url: '/api/admin/sites', headers: { authorization: `Bearer ${admin.token}` } }))
        .statusCode,
    ).toBe(200)
  })

  test('the test sign-in only exists when it is switched on', async () => {
    const off = testApp()
    const refused = await off.app.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: { 'x-setup-token': 'setup-token' },
      payload: { id: 'dev', kind: 'dev', label: 'Test' },
    })
    expect(refused.statusCode).toBe(400)

    const on = testApp({}, { DEV_LOGIN: '1' })
    await on.app.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: { 'x-setup-token': 'setup-token' },
      payload: { id: 'dev', kind: 'dev', label: 'Test' },
    })
    const { ticket, state } = (
      await on.app.inject({ method: 'POST', url: '/api/auth/tickets', payload: {} })
    ).json<{ ticket: string; state: string }>()
    expect((await on.app.inject({ url: `/auth/start/dev?state=${state}` })).headers.location).toContain(
      '/auth/dev',
    )

    const done = await on.app.inject({
      method: 'POST',
      url: '/auth/dev',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `state=${encodeURIComponent(state)}&name=Tester`,
    })
    expect(done.body).toContain('You are signed in')

    const claimed = await on.app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      payload: { ticket, code: passOf(done.body).code },
    })
    expect(claimed.json<Session>().me.name).toBe('Tester')
  })

  test('old sign-in rows make room, so nobody can shut sign-in by starting many', async () => {
    const clock = { at: Date.parse('2026-12-22T12:00:00Z') }
    const { app, deps } = testApp({ now: () => new Date(clock.at) })
    const start = (address: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/tickets',
        remoteAddress: address,
        payload: { site_id: null },
      })

    for (let round = 0; round < 60; round += 1) expect((await start('203.0.113.9')).statusCode).toBe(201)
    expect((await start('203.0.113.9')).statusCode).toBe(429)
    expect((await start('203.0.113.10')).statusCode).toBe(201)
    expect(countOf(deps.db, login, undefined)).toBe(61)

    clock.at += 16 * 60_000
    expect((await start('203.0.113.9')).statusCode).toBe(201)
    expect(countOf(deps.db, login, undefined)).toBe(1)

    for (let round = 0; round < 5010; round += 1) {
      expect((await start(`198.51.${Math.floor(round / 250)}.${round % 250}`)).statusCode).toBe(201)
    }
    expect(countOf(deps.db, login, undefined)).toBe(5000)
  })

  test('a name from the provider is cleaned before it is shown', () => {
    const { deps } = testApp()
    const named = (name: string | null) =>
      signInWith(deps, 'test', {
        subject: String(name),
        name,
        email: 'anna@example.org',
        avatar_url: null,
      }).display_name

    expect(named('Anna\u202Enimda\nline2\u0007')).toBe('Anna nimda line2')
    expect(named('\u200b\u202e')).toBe('Guest')
    expect(named(null)).toBe('Guest')
  })
})
