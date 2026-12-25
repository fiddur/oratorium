import type { AdminMe, Session } from '@oratorium/shared'

import { describe, expect, test } from 'vitest'

import { HOST, testApp } from '../testing/harness.ts'

const OWN = 'https://comments.example.org'

const ISSUER = 'https://id.example.org'

const answer = (body: unknown) => Promise.resolve(Response.json(body))

const fakeProvider = (seen: { token?: URLSearchParams }): typeof fetch =>
  ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)

    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return answer({
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
      })
    }
    if (url === `${ISSUER}/token`) {
      seen.token = new URLSearchParams(String(init?.body))

      return answer({ access_token: 'access' })
    }
    if (url === `${ISSUER}/userinfo`) {
      return answer({ sub: 'u1', name: 'Anna Berg', email: 'Anna@Example.org', email_verified: true })
    }

    return Promise.reject(new Error(`unexpected request to ${url}`))
  }) as typeof fetch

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
      payload: { site_id: 'blog' },
    })
    expect(ticketed.statusCode).toBe(201)
    const { ticket, state } = ticketed.json<{ ticket: string; state: string }>()

    const chooser = await app.inject({ url: `/auth/login?state=${state}` })
    expect(chooser.body).toContain('Continue with\n                  Home SSO')
    expect(chooser.body).toContain('Field notes')

    const waiting = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket },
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

    const elsewhere = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: 'https://elsewhere.example' },
      payload: { ticket },
    })
    expect(elsewhere.statusCode).toBe(404)

    const claimed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket },
    })
    const session = claimed.json<Session>()
    expect(session.me).toMatchObject({ name: 'Anna Berg', role: 'user' })

    const again = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket },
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
      await app.inject({ url: `/auth/home/callback?state=${state}&code=c` })

      return (
        await app.inject({ method: 'POST', url: '/api/auth/claim', payload: { ticket } })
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

    const claimed = await on.app.inject({ method: 'POST', url: '/api/auth/claim', payload: { ticket } })
    expect(claimed.json<Session>().me.name).toBe('Tester')
  })
})
