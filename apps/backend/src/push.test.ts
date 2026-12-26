import type { Comment, PushOverview, Thread } from '@oratorium/shared'

import { describe, expect, test } from 'vitest'

import type { PretendBrowser } from './testing/push.ts'

import { site, siteOwner } from './db/schema.ts'
import { HOST, testApp } from './testing/harness.ts'
import { pretendPushService } from './testing/push.ts'

const HOME = 'https://comments.example.org'

type Headers = Record<string, string>

interface Who {
  id: string
  headers: Headers
}

const setup = (moderation: 'open' | 'first' | 'all' = 'open') => {
  const service = pretendPushService()
  const warnings: string[] = []
  const made = testApp({ fetch: service.fetch, warn: (message) => warnings.push(message) })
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
    expect(warnings).toEqual(['A push notice was refused by push.example.net: 403'])

    service.answers.set(endpoint, [410])
    await post(bo, 'Three')
    expect((await thread(anna)).follow?.push_here).toBe(false)
  })
})
