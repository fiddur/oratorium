import type { Comment, PushOverview, Thread } from '@oratorium/shared'

import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'

import type { Deps } from './deps.ts'
import type { PretendBrowser } from './testing/push.ts'

import { account, comment, fediLink, session, site, siteOwner } from './db/schema.ts'
import { announce } from './services/announce.ts'
import { addDevice, endLapsed, testPush } from './services/push.ts'
import { HOST, testApp } from './testing/harness.ts'
import { pretendPushService } from './testing/push.ts'

const HOME = 'https://comments.example.org'

type Headers = Record<string, string>

interface Who {
  id: string
  headers: Headers
}

const sessionOf = ({ db }: Deps, accountId: string) => ({
  hash: db.select().from(session).where(eq(session.account_id, accountId)).get()?.token_hash ?? '',
})

const setup = (moderation: 'open' | 'first' | 'all' = 'open', overrides: Partial<Deps> = {}) => {
  const service = pretendPushService()
  const warnings: string[] = []
  const made = testApp({ fetch: service.fetch, warn: (message) => warnings.push(message), ...overrides })
  const { app, deps, person } = made
  for (const id of ['blog', 'other']) {
    deps.db
      .insert(site)
      .values({
        id,
        name: id === 'blog' ? 'Field notes' : 'Other',
        origins: [HOST],
        moderation,
        notify: 'none',
        ratings: true,
        created_at: '2026-12-01T00:00:00.000Z',
      })
      .run()
  }

  const ticket = (who: Who, site_id: string | null = 'blog', language = 'en') =>
    app.inject({
      method: 'POST',
      url: '/api/push/tickets',
      headers: who.headers,
      payload: { site_id, language },
    })

  const register = (given: string, { endpoint, keys }: PretendBrowser, origin = HOME) =>
    app.inject({
      method: 'POST',
      url: '/api/push/devices',
      headers: { origin, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36' },
      payload: { ticket: given, endpoint, keys },
    })

  const turnOn = async (who: Who, name: string, site_id: string | null = 'blog', language = 'en') => {
    const browser = service.browser(name)
    const answered = await ticket(who, site_id, language)
    expect(answered.statusCode).toBe(201)
    const saved = await register(answered.json<{ ticket: string }>().ticket, browser)
    expect(saved.statusCode).toBe(204)

    return browser
  }

  const post = async (who: Who, markdown: string, parent_id: string | null = null, extra: object = {}) => {
    const answered = await app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: who.headers,
      payload: {
        page_key: 'post-1',
        page_url: `${HOST}/post-1`,
        page_title: 'Post one',
        parent_id,
        markdown,
        ...extra,
      },
    })
    expect(answered.statusCode).toBe(201)
    await settled()

    return answered.json<Comment>()
  }

  const follow = (who: Who, following = true, page_url = `${HOST}/post-1`) =>
    app.inject({
      method: 'PUT',
      url: '/api/sites/blog/follow',
      headers: who.headers,
      payload: { page_key: 'post-1', page_url, page_title: 'Post one', following },
    })

  const status = async (who: Who, id: string, to: 'visible' | 'hidden') => {
    const answered = await app.inject({
      method: 'POST',
      url: `/api/comments/${id}/status`,
      headers: who.headers,
      payload: { status: to },
    })
    expect(answered.statusCode).toBe(200)
    await settled()
  }

  const thread = async (who: Who) =>
    (await app.inject({ url: '/api/sites/blog/thread?page=post-1', headers: who.headers })).json<Thread>()

  const own = (who: Who, site_id = 'blog') =>
    deps.db.insert(siteOwner).values({ site_id, account_id: who.id }).run()

  const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

  const told = () =>
    service.pushed.splice(0).map(({ endpoint, title }) => `${endpoint.split('/').at(-1)}: ${title}`)

  return {
    ...made,
    person,
    service,
    warnings,
    ticket,
    register,
    turnOn,
    post,
    follow,
    status,
    thread,
    own,
    settled,
    told,
  }
}

describe('who is told about a comment', () => {
  test('a reply reaches the one replied to and leads to the comment on the page', async () => {
    const { person, turnOn, post, service } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await turnOn(anna, 'anna')
    const first = await post(anna, 'Hello')
    const reply = await post(bo, 'Hi **there**', first.id)

    expect(service.pushed).toMatchObject([
      {
        title: 'Bo replied on Post one',
        body: 'Hi there',
        url: `${HOST}/post-1#oratorium-${reply.id}`,
        authorization: expect.stringMatching(/^vapid t=/),
      },
    ])
  })

  test('commenting follows the page, until the person stops following', async () => {
    const { person, turnOn, post, follow, thread, told } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await turnOn(anna, 'anna')
    const mine = await post(anna, 'Hello')
    expect((await thread(anna)).follow).toEqual({ following: true, push_here: true })

    await post(bo, 'Something else', null, { rating: 4 })
    expect(told()).toEqual(['anna: Bo commented on Post one'])

    expect((await follow(anna, false)).statusCode).toBe(204)
    expect((await thread(anna)).follow?.following).toBe(false)
    await post(bo, 'More')
    expect(told()).toEqual([])

    await post(bo, 'An answer', mine.id)
    expect(told()).toEqual(['anna: Bo replied on Post one'])
  })

  test('someone who never commented can follow, also before the first comment', async () => {
    const { person, turnOn, post, follow, thread, told } = setup()
    const [anna, bo, cia] = [person('Anna'), person('Bo'), person('Cia')]
    await turnOn(anna, 'anna')
    await turnOn(cia, 'cia')
    expect((await follow(anna)).statusCode).toBe(204)
    expect((await thread(anna)).follow?.following).toBe(true)

    await post(bo, 'First')
    expect(told()).toEqual(['anna: Bo commented on Post one'])
    expect((await follow(anna, true, 'https://elsewhere.example/x')).statusCode).toBe(400)
  })

  test('an owner hears about every comment on their site and no other', async () => {
    const { person, turnOn, post, own, told } = setup()
    const [owner, other, bo] = [
      person('Owner', { origin: HOME }),
      person('Other', { origin: HOME }),
      person('Bo'),
    ]
    own(owner)
    own(other, 'other')
    await turnOn(owner, 'owner', null)
    await turnOn(other, 'other', null)
    await post(bo, 'Hello')

    expect(told()).toEqual(['owner: Bo commented on Post one'])
  })

  test('a held comment is told to owners only, and to followers once when approved', async () => {
    const { person, turnOn, post, follow, status, own, told, service } = setup('all')
    const [owner, second, anna, bo] = [person('Owner'), person('Second'), person('Anna'), person('Bo')]
    own(owner)
    own(second)
    await turnOn(owner, 'owner')
    await turnOn(second, 'second')
    await turnOn(anna, 'anna')
    await follow(anna)

    const held = await post(bo, 'Hello')
    expect(service.pushed.map((one) => one.url)).toEqual(
      Array.from({ length: 2 }, () => `${HOME}/admin/comments/${held.id}`),
    )
    expect(told()).toEqual([
      'owner: Waiting for approval: Bo on Post one',
      'second: Waiting for approval: Bo on Post one',
    ])

    await status(owner, held.id, 'visible')
    expect(told()).toEqual(['anna: Bo commented on Post one'])

    await status(owner, held.id, 'hidden')
    await status(owner, held.id, 'visible')
    expect(told()).toEqual([])
  })

  test('one browser gets one notice, and the writer and blocked people none', async () => {
    const { app, person, turnOn, post, follow, own, told } = setup()
    const [owner, home, bo] = [person('Owner'), person('Owner', { origin: HOME }), person('Bo')]
    const admin = person('Admin', { admin: true, origin: HOME })
    own(owner)
    await turnOn(owner, 'same')
    await turnOn(home, 'same', null)
    await turnOn(bo, 'bo')
    await follow(owner)
    await post(bo, 'Hello')
    expect(told()).toEqual(['same: Bo commented on Post one'])

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/admin/people/${bo.id}/block`,
      headers: admin.headers,
      payload: {},
    })
    expect(blocked.statusCode).toBeLessThan(300)
    await post(owner, 'Mine')
    expect(told()).toEqual([])
  })

  test('choices switch kinds off', async () => {
    const { app, person, turnOn, post, own, told } = setup()
    const [home, anna, bo] = [person('Anna', { origin: HOME }), person('Anna'), person('Bo')]
    own(anna)
    await turnOn(home, 'anna', null)
    const mine = await post(anna, 'Hello')
    const choose = (choice: object) =>
      app.inject({ method: 'PUT', url: '/api/push/choice', headers: home.headers, payload: choice })

    await choose({ replies: true, pages: false, sites: false })
    await post(bo, 'Another')
    await post(bo, 'Answer', mine.id)
    expect(told()).toEqual(['anna: Bo replied on Post one'])

    expect((await choose({ replies: false, pages: false, sites: false })).statusCode).toBe(200)
    await post(bo, 'Answer', mine.id)
    expect(told()).toEqual([])
    expect(
      (await app.inject({ method: 'PUT', url: '/api/push/choice', headers: anna.headers, payload: {} }))
        .statusCode,
    ).toBe(401)
  })

  test('speaks the language it was turned on in', async () => {
    const { person, turnOn, post, follow, told } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await turnOn(anna, 'anna', 'blog', 'sv')
    await follow(anna)
    await post(bo, 'Hej')

    expect(told()).toEqual(['anna: Bo kommenterade på Post one'])
  })
})

describe('odd cases', () => {
  test("a reply from the person's own fediverse account is their own", async () => {
    const { deps, person, turnOn, post, told } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await turnOn(anna, 'anna')
    const mine = await post(anna, 'Hello')
    const answer = await post(bo, 'From elsewhere', mine.id)
    expect(told()).toHaveLength(1)

    const profile_url = 'https://social.example/@anna'
    deps.db
      .insert(fediLink)
      .values({
        account_id: anna.id,
        host: 'social.example',
        handle: 'anna@social.example',
        profile_url,
        access_token: 'x',
        max_characters: 500,
        created_at: '2026-12-01T00:00:00.000Z',
      })
      .run()
    deps.db
      .update(account)
      .set({ kind: 'remote', remote_url: profile_url })
      .where(eq(account.id, bo.id))
      .run()
    deps.db.update(comment).set({ announced_at: null }).where(eq(comment.id, answer.id)).run()
    await announce(deps, answer.id)
    expect(told()).toEqual([])
  })

  test('the first comment decides the title and address, not an earlier follower', async () => {
    const { app, person, turnOn, post, service } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await turnOn(anna, 'anna')
    await app.inject({
      method: 'PUT',
      url: '/api/sites/blog/follow',
      headers: anna.headers,
      payload: { page_key: 'post-1', page_url: `${HOST}/evil`, page_title: 'FREE MONEY', following: true },
    })
    const made = await post(bo, 'Hello')

    expect(service.pushed).toMatchObject([
      { title: 'Bo commented on Post one', url: `${HOST}/post-1#oratorium-${made.id}` },
    ])
  })

  test('a failure while telling is only a warning', async () => {
    const { deps, person, post, warnings } = setup()
    const made = await post(person('Bo'), 'Hello')
    const broken = {
      ...deps,
      now: () => {
        throw new Error('no clock')
      },
    }
    deps.db.update(comment).set({ announced_at: null }).where(eq(comment.id, made.id)).run()
    await announce(broken, made.id)

    expect(warnings).toEqual([`Could not tell about comment ${made.id}: Error: no clock`])
  })
})

describe('turning notifications on and off', () => {
  test('a ticket works once, from this server only, and not after a quarter of an hour', async () => {
    const { app, person, ticket, register, service, clock } = setup()
    const anna = person('Anna')
    const browser = service.browser('anna')
    const given = (await ticket(anna)).json<{ ticket: string }>().ticket

    const page = await app.inject({ url: `/push?ticket=${given}` })
    expect(page.statusCode).toBe(200)
    expect(page.body).toContain('For Anna, about Field notes.')
    expect((await register(given, browser, HOST)).statusCode).toBe(403)
    expect((await register(given, { ...browser, endpoint: 'http://push.example.net/x' })).statusCode).toBe(
      400,
    )
    expect((await register(given, browser)).statusCode).toBe(204)
    expect((await register(given, browser)).statusCode).toBe(410)

    const late = (await ticket(anna)).json<{ ticket: string }>().ticket
    clock.at += 16 * 60_000
    expect((await register(late, browser)).statusCode).toBe(410)
    expect((await app.inject({ url: `/push?ticket=${late}` })).statusCode).toBe(400)
  })

  test('a session made on a site cannot ask for every site', async () => {
    const { person, ticket } = setup()

    expect((await ticket(person('Anna'), null)).statusCode).toBe(401)
    expect((await ticket(person('Anna', { origin: 'https://evil.example' }))).statusCode).toBe(403)
  })

  test('a push service on a private address is refused', async () => {
    const service = pretendPushService()
    const { app, person } = testApp({ public_host: () => Promise.resolve(false), fetch: service.fetch })
    const home = person('Anna', { origin: HOME })
    const { ticket } = (
      await app.inject({ method: 'POST', url: '/api/push/tickets', headers: home.headers, payload: {} })
    ).json<{ ticket: string }>()
    const { endpoint, keys } = service.browser('anna')
    const answered = await app.inject({
      method: 'POST',
      url: '/api/push/devices',
      headers: { origin: HOME },
      payload: { ticket, endpoint, keys },
    })

    expect(answered.statusCode).toBe(400)
  })

  test('signing out and turning off both stop it', async () => {
    const { app, person, turnOn, post, follow, thread, told } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    await follow(anna)
    await turnOn(anna, 'anna')
    await app.inject({ method: 'DELETE', url: '/api/sites/blog/push', headers: anna.headers })
    expect((await thread(anna)).follow).toEqual({ following: true, push_here: false })

    await turnOn(anna, 'anna')
    await app.inject({ method: 'POST', url: '/api/logout', headers: anna.headers })
    await post(bo, 'Hello')
    expect(told()).toEqual([])
  })

  test('a ticket dies with the session it was asked from', async () => {
    const { app, person, ticket, register, service } = setup()
    const anna = person('Anna')
    const given = (await ticket(anna)).json<{ ticket: string }>().ticket
    await app.inject({ method: 'POST', url: '/api/logout', headers: anna.headers })

    expect((await register(given, service.browser('anna'))).statusCode).toBe(410)
  })

  test('a browser that changes hands stops telling the one before', async () => {
    const { person, turnOn, post, own, told } = setup('all')
    const [owner, cia, bo] = [person('Owner'), person('Cia'), person('Bo')]
    own(owner)
    await turnOn(owner, 'shared')
    await turnOn(cia, 'shared')
    await post(bo, 'Hello')

    expect(told()).toEqual([])
  })

  test('a sign-in that runs out ends it, with a last word', async () => {
    const { deps, person, turnOn, post, follow, service, told, clock } = setup()
    const anna = person('Anna')
    await turnOn(anna, 'anna')
    await follow(anna)
    await endLapsed(deps)
    expect(told()).toEqual([])

    clock.at += 91 * 86_400_000
    await post(person('Bo'), 'Hello')
    expect(told()).toEqual([])
    await endLapsed(deps)
    await endLapsed(deps)
    expect(service.pushed).toMatchObject([{ title: 'Field notes', url: HOST, tag: 'lapsed' }])
  })

  test('keys no browser could have made are refused, before any name is looked up', async () => {
    const looked: string[] = []
    const { app, person } = testApp({
      public_host: (name) => {
        looked.push(name)

        return Promise.resolve(true)
      },
    })
    const home = person('Anna', { origin: HOME })
    const { ticket } = (
      await app.inject({ method: 'POST', url: '/api/push/tickets', headers: home.headers, payload: {} })
    ).json<{ ticket: string }>()
    const send = (given: string) =>
      app.inject({
        method: 'POST',
        url: '/api/push/devices',
        headers: { origin: HOME },
        payload: {
          ticket: given,
          endpoint: 'https://push.example.net/x',
          keys: {
            p256dh: Buffer.alloc(65, 4).toString('base64url'),
            auth: Buffer.alloc(16).toString('base64url'),
          },
        },
      })

    expect((await send(ticket)).statusCode).toBe(400)
    expect((await send('x'.repeat(43))).statusCode).toBe(410)
    expect(looked).toEqual([])
  })

  test('a device that keeps failing for days is dropped', async () => {
    const { person, turnOn, post, follow, service, thread, clock } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    const { endpoint } = await turnOn(anna, 'anna')
    await follow(anna)
    const fail = async (times: number) => {
      service.answers.set(
        endpoint,
        Array.from({ length: times }, () => 403),
      )
      for (let index = 0; index < times; index += 1) await post(bo, `Number ${index}`)
    }
    const on = async () => (await thread(anna)).follow?.push_here

    await fail(1)
    clock.at += 4 * 86_400_000
    await fail(1)
    expect(await on()).toBe(true)
    await fail(3)
    expect(await on()).toBe(false)
  })

  test('a notice waiting to be retried is dropped when the comment is hidden', async () => {
    const waits: (() => void)[] = []
    const { person, turnOn, post, follow, status, own, service, settled, told } = setup('open', {
      wait: () => new Promise((resolve) => waits.push(resolve)),
    })
    const [owner, anna, bo] = [person('Owner'), person('Anna'), person('Bo')]
    own(owner)
    const { endpoint } = await turnOn(anna, 'anna')
    await follow(anna)
    service.answers.set(endpoint, [503])
    const made = await post(bo, 'Rude')
    expect(waits).toHaveLength(1)
    await status(owner, made.id, 'hidden')
    waits[0]?.()
    await settled()

    expect(told()).toEqual([])
  })

  test('devices that never answer hold up nobody else', async () => {
    const service = pretendPushService()
    const { deps, person } = testApp({
      fetch: (input, init) =>
        new Request(input).url.includes('/dead') ? new Promise(() => undefined) : service.fetch(input, init),
    })
    const add = (who: Who, name: string) => {
      const { hash } = sessionOf(deps, who.id)
      addDevice(
        deps,
        { account_id: who.id, site_id: null, session_hash: hash, language: 'en' },
        service.browser(name),
        name,
      )
    }
    const [mallory, anna] = [person('Mallory', { origin: HOME }), person('Anna', { origin: HOME })]
    for (let index = 0; index < 10; index += 1) add(mallory, `dead${index}`)
    add(anna, 'anna')
    for (let index = 0; index < 5; index += 1) void testPush(deps, mallory.id)
    await testPush(deps, anna.id)

    expect(service.pushed).toHaveLength(1)
  })

  test('the overview lists devices and pages, and both can be ended there', async () => {
    const { app, person, turnOn, post, settled, told } = setup()
    const [anna, home] = [person('Anna'), person('Anna', { origin: HOME })]
    await turnOn(anna, 'phone')
    await turnOn(home, 'laptop', null)
    await post(anna, 'Hello')
    const call = async (method: 'GET' | 'DELETE' | 'POST', url: string) =>
      (await app.inject({ method, url, headers: home.headers })).json<PushOverview>()

    const seen = await call('GET', '/api/push')
    expect(seen.owns_site).toBe(false)
    expect(seen.devices).toMatchObject([
      { site_name: 'Field notes', label: 'Chrome on Linux' },
      { site_name: null, label: 'Chrome on Linux' },
    ])
    expect(seen.follows).toMatchObject([
      { title: 'Post one', url: `${HOST}/post-1`, site_name: 'Field notes' },
    ])

    await call('POST', '/api/push/test')
    await settled()
    expect(told()).toEqual(['phone: Oratorium', 'laptop: Oratorium'])

    expect((await call('DELETE', `/api/push/follows/${seen.follows[0]?.id}`)).follows).toEqual([])
    expect((await call('DELETE', `/api/push/devices/${seen.devices[0]?.id}`)).devices).toHaveLength(1)
  })

  test('a browser that is gone is forgotten; a service that is away is asked again', async () => {
    const { person, turnOn, post, follow, service, thread, told, warnings } = setup()
    const [anna, bo] = [person('Anna'), person('Bo')]
    const { endpoint } = await turnOn(anna, 'anna')
    await follow(anna)

    service.answers.set(endpoint, [503, 429])
    await post(bo, 'One')
    expect(told()).toEqual(['anna: Bo commented on Post one'])

    service.answers.set(endpoint, [403])
    await post(bo, 'Two')
    expect(warnings).toEqual(['Could not send a push notice through push.example.net: 403'])

    service.answers.set(endpoint, [410])
    await post(bo, 'Three')
    expect((await thread(anna)).follow?.push_here).toBe(false)
  })
})
