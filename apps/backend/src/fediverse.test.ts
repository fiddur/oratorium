import type { Comment, ModerationList, Session, Thread } from '@oratorium/shared'

import { eq } from 'drizzle-orm'
import { describe, expect, test, vi } from 'vitest'

import type { Deps } from './deps.ts'
import type { Memory } from './services/fedi-replies.ts'

import { fediLink, fediStatus, identity, comment as stored } from './db/schema.ts'
import { checkReplies, createMemory, nextCheck, textOfHtml } from './services/fedi-replies.ts'
import { plainOf, resumeShares, statusText } from './services/fediverse.ts'
import { HOST, testApp } from './testing/harness.ts'
import { fakeMastodon } from './testing/mastodon.ts'

const OWN = 'https://comments.example.org'

type Who = { headers: Record<string, string> }

const settled = (check: () => void) => vi.waitFor(check, { timeout: 2000, interval: 5 })

const setup = async (site: Record<string, unknown> = {}, overrides: Partial<Deps> = {}) => {
  const fedi = fakeMastodon()
  const warnings: string[] = []
  const made = testApp({ fetch: fedi.fetch, warn: (message) => warnings.push(message), ...overrides })
  const { app } = made
  const admin = made.person('Fredrik', { admin: true, origin: OWN })

  await app.inject({
    method: 'POST',
    url: '/api/admin/sites',
    headers: admin.headers,
    payload: {
      id: 'blog',
      name: 'Field notes',
      origins: [HOST],
      moderation: 'open',
      notify: 'none',
      ratings: true,
      owner_ids: [],
      ...site,
    },
  })
  const added = await app.inject({
    method: 'POST',
    url: '/api/admin/providers',
    headers: admin.headers,
    payload: { id: 'mastodon', kind: 'mastodon', label: 'Mastodon' },
  })
  expect(added.statusCode).toBe(201)

  const ticketFor = async (who?: Who) =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/auth/tickets',
        headers: who?.headers ?? { origin: HOST },
        payload: { site_id: 'blog', connect: who !== undefined },
      })
    ).json<{ ticket: string; state: string }>()

  const start = (state: string, server: string) =>
    app.inject({
      method: 'POST',
      url: '/auth/start/mastodon',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ state, server }).toString(),
    })

  const choose = (state: string, nonce: string, choice: string) =>
    app.inject({
      method: 'POST',
      url: '/auth/connect',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ state, nonce, choice }).toString(),
    })

  const through = async (
    name: string,
    server: string,
    who?: Who,
    claimer: Who | undefined = who,
    choice = 'yes',
  ) => {
    const { ticket, state } = await ticketFor(who)
    const onward = await start(state, server)
    const back = await app.inject({ url: `/auth/mastodon/callback?state=${state}&code=${name}` })
    const nonce = /name="nonce" value="([^"]+)"/.exec(back.body)?.[1]
    const done = nonce === undefined || choice === 'wait' ? back : await choose(state, nonce, choice)
    const code = /data-pass="[^."]+\.([^"]+)"/.exec(done.body)?.[1] ?? 'no-code-was-handed-out-yet'
    const claimed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: claimer?.headers ?? { origin: HOST },
      payload: { ticket, code },
    })

    return { onward, back, done, claimed, state }
  }

  const signIn = async (name: string, server = 'social.example') => {
    const { claimed } = await through(name, server)
    const session = claimed.json<Session>()

    return { ...session, headers: { authorization: `Bearer ${session.token}`, origin: HOST } }
  }

  const post = (who: Who, markdown: string, more: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: who.headers,
      payload: {
        page_key: 'post-1',
        page_url: `${HOST}/post-1`,
        page_title: 'Post one',
        parent_id: null,
        markdown,
        share: true,
        ...more,
      },
    })

  const thread = async (who?: Who) =>
    (
      await app.inject({
        url: '/api/sites/blog/thread?page=post-1',
        headers: who?.headers ?? { origin: HOST },
      })
    ).json<Thread>()

  const later = (ms: number): void => {
    made.clock.at += ms
  }

  const memory = createMemory()
  const read = (using: Memory = memory) => checkReplies(made.deps, () => true, using)

  const queue = async (status: string) =>
    (
      await app.inject({
        url: `/api/moderation/comments?status=${status}`,
        headers: admin.headers,
      })
    ).json<ModerationList>().comments

  const sent = (count: number) =>
    settled(() => {
      expect(fedi.statuses).toHaveLength(count)
      expect(made.deps.db.select().from(fediStatus).where(eq(fediStatus.kind, 'posted')).all()).toHaveLength(
        count,
      )
    })

  return {
    ...made,
    fedi,
    admin,
    start,
    choose,
    through,
    signIn,
    post,
    thread,
    later,
    read,
    queue,
    warnings,
    sent,
  }
}

describe('signing in with a fediverse account', () => {
  test('asks for the server, introduces itself once and remembers the account', async () => {
    const { app, fedi, start, through, signIn, deps } = await setup()
    const ticket = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog' },
    })
    const { state } = ticket.json<{ state: string }>()

    const asked = await app.inject({ url: `/auth/start/mastodon?state=${state}` })
    expect(asked.statusCode).toBe(200)
    expect(asked.body).toContain('name="server"')

    const odd = await start(state, 'localhost')
    expect(odd.statusCode).toBe(400)
    expect(odd.body).toContain('does not look like a server name')

    const { onward, done } = await through('anna', '@Anna@Example.Social')
    expect(onward.body).toContain(
      'https://social.example/oauth/authorize?response_type=code&amp;client_id=client-1',
    )
    expect(onward.body).toContain('scope=profile+write%3Astatuses')
    expect(onward.body).toContain('code_challenge_method=S256')
    expect(done.statusCode).toBe(200)

    const anna = await signIn('anna')
    expect(anna.me.name).toBe('Anna')
    expect(anna.me.fediverse).toEqual({ handle: 'anna@example.social', url: 'https://social.example/@anna' })
    expect(fedi.state.apps).toBe(1)
    expect(deps.db.select().from(fediLink).all()).toHaveLength(1)
    expect(JSON.stringify(anna)).not.toContain('tok-anna')
  })

  test('only reaches servers on the public internet', async () => {
    const { app, fedi, start } = await setup({}, { public_host: () => Promise.resolve(false) })
    const ticket = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog' },
    })
    const { state } = ticket.json<{ state: string }>()
    const refused = await start(state, 'intranet.example')

    expect(refused.statusCode).toBe(400)
    expect(refused.body).toContain('name="server"')
    expect(fedi.asked).toHaveLength(0)
  })

  test('a person signed in another way can connect their account, but not take over one in use', async () => {
    const { person, through, signIn, thread, app } = await setup()
    const maria = person('Maria')
    expect((await thread(maria)).me?.fediverse).toBeNull()

    const { claimed } = await through('maria', 'social.example', maria)
    const session = claimed.json<Session>()
    expect(session.me.id).toBe(maria.id)
    expect(session.me.fediverse?.handle).toBe('maria@example.social')

    await signIn('anna')
    const taken = await through('anna', 'social.example', maria)
    expect(taken.done.statusCode).toBe(409)
    expect(taken.done.body).toContain('already used by someone else')

    const stranger = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog', connect: true },
    })
    expect(stranger.statusCode).toBe(401)

    const dropped = await app.inject({ method: 'DELETE', url: '/api/me/fediverse', headers: maria.headers })
    expect(dropped.json<Session['me']>().fediverse).toBeNull()
  })
})

describe('what a server or a stranger cannot do with sign-in', () => {
  test('a connect is shown to whoever signed in, and nothing is attached before they agree', async () => {
    const { app, deps, fedi, person, through, choose, thread, later } = await setup()
    const mallory = person('Mallory')
    const linked = () => deps.db.select().from(fediLink).all()
    const known = () => deps.db.select().from(identity).where(eq(identity.provider_id, 'mastodon')).all()

    const shown = await through('victim', 'social.example', mallory, mallory, 'wait')
    expect(shown.back.body).toContain('Connect @victim@example.social?')
    expect(shown.back.body).toContain('Mallory')
    expect(shown.back.body).toContain('blog.example.org')
    expect(shown.back.body).not.toContain('data-pass')
    expect(shown.claimed.statusCode).toBe(202)
    expect((await choose(shown.state, 'guessed', 'yes')).statusCode).toBe(400)
    expect(linked()).toHaveLength(0)
    expect(known()).toHaveLength(0)

    const declined = await through('victim', 'social.example', mallory, mallory, 'no')
    expect(declined.done.body).toContain('Nothing was connected.')
    const handedBack = () => fedi.asked.filter((line) => line === 'POST social.example/oauth/revoke')
    expect(declined.claimed.statusCode).toBe(404)
    expect(handedBack()).toHaveLength(0)
    expect(linked()).toHaveLength(0)

    later(16 * 60_000)
    await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog' },
    })
    await settled(() => expect(handedBack()).toHaveLength(1))

    const stranger = await through('victim', 'social.example', mallory, { headers: { origin: HOST } })
    expect(stranger.claimed.statusCode).toBe(401)
    const other = await through('victim', 'social.example', mallory, person('Olle'))
    expect(other.claimed.statusCode).toBe(401)
    expect(linked()).toHaveLength(0)
    expect(known()).toHaveLength(0)
    expect((await thread(mallory)).me?.fediverse).toBeNull()

    const own = await through('mallory', 'social.example', mallory)
    expect(own.claimed.statusCode).toBe(200)
    expect((await thread(mallory)).me?.fediverse?.handle).toBe('mallory@example.social')

    const taken = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: person('Nils').headers,
      payload: { site_id: 'blog', connect: true },
    })
    expect(taken.statusCode).toBe(201)
    const again = await through('mallory', 'social.example', person('Nils'))
    expect(again.back.statusCode).toBe(409)
  })

  test('agreeing to one’s own connect does not carry someone else’s sign-in', async () => {
    const { app, deps, fedi, person, start, choose, thread } = await setup()
    const mallory = person('Mallory')
    const made = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: mallory.headers,
      payload: { site_id: 'blog', connect: true },
    })
    const { ticket, state } = made.json<{ ticket: string; state: string }>()
    await start(state, 'social.example')

    const tokens = () => fedi.asked.filter((line) => line === 'POST social.example/oauth/token').length
    const before = tokens()
    fedi.state.hold_tokens = true
    const victim = app.inject({ url: `/auth/mastodon/callback?state=${state}&code=victim` })
    await settled(() => expect(tokens()).toBe(before + 1))
    fedi.state.hold_tokens = false

    const own = await app.inject({ url: `/auth/mastodon/callback?state=${state}&code=mallory` })
    const nonce = /name="nonce" value="([^"]+)"/.exec(own.body)?.[1] ?? ''
    const agreed = await choose(state, nonce, 'yes')
    const code = /data-pass="[^."]+\.([^"]+)"/.exec(agreed.body)?.[1] ?? ''
    fedi.release()
    expect((await victim).body).not.toContain('name="nonce"')

    const claimed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: mallory.headers,
      payload: { ticket, code },
    })
    expect(claimed.statusCode).toBe(200)
    expect(
      deps.db
        .select()
        .from(fediLink)
        .all()
        .map((row) => row.access_token),
    ).toEqual(['tok-mallory'])
    expect((await thread(mallory)).me?.fediverse?.handle).toBe('mallory@example.social')
  })

  test('disconnecting while a connect with the same token waits keeps that token alive', async () => {
    const { app, deps, fedi, person, through, choose, thread } = await setup()
    const maria = person('Maria')
    const handedBack = () => fedi.asked.filter((line) => line === 'POST social.example/oauth/revoke')
    await through('maria', 'social.example', maria)

    const { ticket, state } = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/tickets',
        headers: maria.headers,
        payload: { site_id: 'blog', connect: true },
      })
    ).json<{ ticket: string; state: string }>()
    await app.inject({
      method: 'POST',
      url: '/auth/start/mastodon',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ state, server: 'social.example' }).toString(),
    })
    const back = await app.inject({ url: `/auth/mastodon/callback?state=${state}&code=maria` })
    const nonce = /name="nonce" value="([^"]+)"/.exec(back.body)?.[1] ?? ''

    await app.inject({ method: 'DELETE', url: '/api/me/fediverse', headers: maria.headers })
    expect(deps.db.select().from(fediLink).all()).toHaveLength(0)
    expect(handedBack()).toHaveLength(0)

    const agreed = await choose(state, nonce, 'yes')
    const code = /data-pass="[^."]+\.([^"]+)"/.exec(agreed.body)?.[1] ?? ''
    await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: maria.headers,
      payload: { ticket, code },
    })
    expect((await thread(maria)).me?.fediverse?.handle).toBe('maria@example.social')
    expect(handedBack()).toHaveLength(0)

    await app.inject({ method: 'DELETE', url: '/api/me/fediverse', headers: maria.headers })
    expect(handedBack()).toHaveLength(1)
  })

  test('a token that is replaced is handed back, waiting or in use', async () => {
    const { app, fedi, person, through } = await setup()
    const maria = person('Maria')
    const handedBack = () => fedi.asked.filter((line) => line === 'POST social.example/oauth/revoke')

    const first = await through('one', 'social.example', maria, maria, 'wait')
    expect(handedBack()).toHaveLength(0)
    await app.inject({ url: `/auth/mastodon/callback?state=${first.state}&code=two` })
    await settled(() => expect(handedBack()).toHaveLength(1))

    await through('three', 'social.example', maria)
    expect(handedBack()).toHaveLength(1)
    await through('four', 'social.example', maria)
    await settled(() => expect(handedBack()).toHaveLength(2))
  })

  test('turning a connect down leaves a token that is in use alone', async () => {
    const { fedi, person, signIn, through, post, sent } = await setup()
    const victim = await signIn('victim')
    const refused = await through('victim', 'social.example', person('Mallory'))
    expect(refused.back.statusCode).toBe(409)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fedi.asked.filter((line) => line === 'POST social.example/oauth/revoke')).toHaveLength(0)

    await post(victim, 'Still mine to post')
    await sent(1)
  })

  test('a link with a server in it sends nobody onward', async () => {
    const { app, fedi } = await setup()
    const ticket = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog' },
    })
    const { state } = ticket.json<{ state: string }>()
    const linked = await app.inject({ url: `/auth/start/mastodon?state=${state}&server=social.example` })

    expect(linked.body).toContain('name="server"')
    expect(linked.body).not.toContain('http-equiv')
    expect(fedi.asked).toHaveLength(0)
  })

  test('a server cannot claim someone else’s post as the one it just made', async () => {
    const { fedi, signIn, post, thread, deps, sent, warnings } = await setup()
    const anna = await signIn('anna')
    const top = (await post(anna, 'Mine')).json<Comment>()
    await sent(1)

    const mallory = await signIn('mallory', 'evil.example')
    fedi.state.post_uri = 'https://social.example/statuses/unheard-of'
    await post(mallory, 'From elsewhere')
    await settled(() => expect(warnings).toHaveLength(1))
    expect(deps.db.select().from(fediStatus).all()).toHaveLength(1)

    const nearby = await signIn('nearby')
    fedi.state.post_uri = 'https://social.example/statuses/s1'
    await post(nearby, 'Yours now')
    await settled(() => expect(fedi.statuses).toHaveLength(3))
    await settled(() => expect(warnings).toHaveLength(2))

    const shown = (await thread()).comments
    expect(shown.map((entry) => entry.id)).toContain(top.id)
    expect(shown.find((entry) => entry.id === top.id)?.fediverse_url).toBe('https://social.example/@anna/s1')
    expect(shown.filter((entry) => entry.fediverse_url !== null)).toHaveLength(1)
    expect(deps.db.select().from(fediStatus).all()).toHaveLength(1)
  })

  test('a server that forgot Oratorium is introduced to it again', async () => {
    const { fedi, signIn, later } = await setup()
    await signIn('anna')
    expect(fedi.state.apps).toBe(1)

    await signIn('bo')
    expect(fedi.state.apps).toBe(1)

    fedi.state.forgotten = true
    later(7 * 3_600_000)
    const cia = await signIn('cia')
    expect(fedi.state.apps).toBe(2)
    expect(cia.me.fediverse?.handle).toBe('cia@example.social')
  })

  test('a user name that is more than a name is refused', async () => {
    const { fedi, through, deps } = await setup()
    fedi.state.username = 'x @victim@mastodon.social hi'
    const { done } = await through('anna', 'social.example')

    expect(done.statusCode).toBe(502)
    expect(deps.db.select().from(fediLink).all()).toHaveLength(0)
  })

  test('a handle is found behind the redirect a split setup uses', async () => {
    const { through } = await setup()
    const { onward } = await through('anna', '@anna@handles.example')

    expect(onward.body).toContain('https://social.example/oauth/authorize')
  })
})

describe('posting from the person’s own account', () => {
  test('a review goes out with its stars and the page address, and only when asked', async () => {
    const { fedi, signIn, post, thread, sent } = await setup()
    const anna = await signIn('anna')

    const quiet = await post(anna, 'Just here', { share: false })
    expect(quiet.statusCode).toBe(201)

    const made = (
      await post(anna, 'Made this **twice**. See [notes](https://a.example/n).', { rating: 4 })
    ).json<Comment>()
    await sent(1)
    expect(fedi.statuses[0]?.status).toBe(
      `★★★★☆\n\nMade this twice. See notes https://a.example/n.\n\n${HOST}/post-1`,
    )
    expect(fedi.statuses[0]?.key).toBe(made.id)

    const shown = (await thread()).comments.find((comment) => comment.id === made.id)
    expect(shown?.fediverse_url).toBe('https://social.example/@anna/s1')
  })

  test('a site’s hashtags go on new comments but not replies, and its language on both', async () => {
    const { app, admin, fedi, signIn, post, sent } = await setup({ ratings: false })
    const anna = await signIn('anna')
    const top = (await post(anna, 'Gott')).json<Comment>()
    await sent(1)
    expect(fedi.statuses[0]).toMatchObject({ status: `Gott\n\n${HOST}/post-1`, language: null })

    const save = (more: Record<string, unknown>) =>
      app.inject({
        method: 'PUT',
        url: '/api/admin/sites/blog',
        headers: admin.headers,
        payload: {
          id: 'blog',
          name: 'Field notes',
          origins: [HOST],
          moderation: 'open',
          notify: 'none',
          ...more,
        },
      })
    const settings = { post_tags: ['recipe', 'byggvir'], post_language: 'sv' }
    expect((await save(settings)).json()).toMatchObject(settings)
    expect((await save({})).json()).toMatchObject(settings)
    for (const wrong of [
      { post_tags: ['#recipe'] },
      { post_tags: ['two words'] },
      { post_tags: ['2026'] },
      { post_tags: ['a', 'b', 'c', 'd', 'e', 'f'] },
      { post_language: 'Swedish' },
    ]) {
      expect((await save(wrong)).statusCode).toBe(400)
    }

    await app.inject({
      method: 'PUT',
      url: `/api/comments/${top.id}`,
      headers: anna.headers,
      payload: { markdown: 'Gott' },
    })
    const tagged = `Gott\n\n${HOST}/post-1\n\n#recipe #byggvir`
    await settled(() => expect(fedi.statuses[0]).toMatchObject({ status: tagged, language: 'sv' }))

    await post(anna, 'Håller med', { parent_id: top.id })
    await sent(2)
    expect(fedi.statuses[1]).toMatchObject({ status: `Håller med\n\n${HOST}/post-1`, language: 'sv' })

    expect((await save({ post_tags: [], post_language: null })).json()).toMatchObject({
      post_tags: [],
      post_language: null,
    })
  })

  test('someone without a connected account posts nothing, whatever the request says', async () => {
    const { fedi, person, post } = await setup()
    expect((await post(person('Bo'), 'Hello')).statusCode).toBe(201)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(fedi.statuses).toHaveLength(0)
  })

  test('an edit changes the post and a delete takes it down', async () => {
    const { app, fedi, signIn, post, sent } = await setup()
    const anna = await signIn('anna')
    const made = (await post(anna, 'First words')).json<Comment>()
    await sent(1)

    await app.inject({
      method: 'PUT',
      url: `/api/comments/${made.id}`,
      headers: anna.headers,
      payload: { markdown: 'Better words' },
    })
    await settled(() => expect(fedi.statuses[0]?.status).toContain('Better words'))

    await app.inject({ method: 'DELETE', url: `/api/comments/${made.id}`, headers: anna.headers })
    await sent(0)
  })

  test('no copy of a posted comment is left when it is deleted after disconnecting', async () => {
    const { app, signIn, post, sent, deps } = await setup()
    const anna = await signIn('anna')
    const bo = await signIn('bo')
    const made = (await post(anna, 'First words')).json<Comment>()
    await sent(1)
    await post(bo, 'An answer', { parent_id: made.id, share: false })

    await app.inject({ method: 'DELETE', url: '/api/me/fediverse', headers: anna.headers })
    await app.inject({ method: 'DELETE', url: `/api/comments/${made.id}`, headers: anna.headers })

    expect(deps.db.select().from(fediStatus).all()).toHaveLength(0)
  })

  test('a held comment goes out when it is approved, not before', async () => {
    const { app, fedi, admin, signIn, post, sent } = await setup({ moderation: 'all' })
    const anna = await signIn('anna')
    const made = (await post(anna, 'Waiting')).json<Comment>()
    expect(made.status).toBe('pending')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fedi.statuses).toHaveLength(0)

    await app.inject({
      method: 'POST',
      url: `/api/comments/${made.id}/status`,
      headers: admin.headers,
      payload: { status: 'visible' },
    })
    await sent(1)
  })

  test('a reply on the page answers the post on the same server and mentions across servers', async () => {
    const { fedi, signIn, person, post, sent } = await setup()
    const anna = await signIn('anna')
    const bo = await signIn('bo')
    const cia = await signIn('cia', 'other.example')
    const top = (await post(anna, 'Top')).json<Comment>()
    await sent(1)

    await post(bo, '@Anna thanks', { parent_id: top.id })
    await sent(2)
    expect(fedi.statuses[1]?.in_reply_to_id).toBe('s1')
    expect(fedi.statuses[1]?.status.startsWith('@anna@example.social\n\n@\u200bAnna thanks')).toBe(true)

    await post(cia, 'Me too', { parent_id: top.id })
    await sent(3)
    expect(fedi.statuses[2]?.in_reply_to_id).toBeNull()
    expect(fedi.statuses[2]?.status.startsWith('@anna@example.social\n\nMe too')).toBe(true)

    const plain = (await post(person('Dan'), 'No account')).json<Comment>()
    await post(bo, 'Reply to a page-only comment', { parent_id: plain.id })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fedi.statuses).toHaveLength(3)
  })

  test('a server that is down is tried again, and a refusal is not', async () => {
    const { fedi, signIn, post, deps } = await setup()
    const anna = await signIn('anna')
    fedi.state.down = true
    const made = (await post(anna, 'Into the void')).json<Comment>()
    await settled(() =>
      expect(fedi.asked.filter((line) => line === 'POST social.example/api/v1/statuses')).toHaveLength(3),
    )
    await settled(() =>
      expect(deps.db.select().from(fediStatus).where(eq(fediStatus.comment_id, made.id)).all()).toHaveLength(
        0,
      ),
    )
    expect(fedi.statuses).toHaveLength(0)

    fedi.state.down = false
    fedi.state.refuse = true
    const before = fedi.asked.length
    await post(anna, 'Not allowed')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fedi.asked.slice(before).filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  test('a comment deleted while its post is on the way takes the post down again', async () => {
    const { app, fedi, signIn, post, deps } = await setup()
    const anna = await signIn('anna')
    fedi.state.hold_posts = true
    const made = (await post(anna, 'Changed my mind')).json<Comment>()
    await settled(() => expect(fedi.statuses).toHaveLength(1))

    await app.inject({ method: 'DELETE', url: `/api/comments/${made.id}`, headers: anna.headers })
    fedi.release()
    await settled(() => expect(fedi.statuses).toHaveLength(0))
    expect(deps.db.select().from(fediStatus).all()).toHaveLength(0)
  })

  test('a reply read back while it is being posted does not show twice', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    const bo = await signIn('bo')
    const top = (await post(anna, 'Top')).json<Comment>()
    await sent(1)

    fedi.state.hold_posts = true
    await post(bo, 'Mine', { parent_id: top.id })
    await settled(() => expect(fedi.statuses).toHaveLength(2))
    later(3 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(3)

    fedi.release()
    await sent(2)
    const shown = (await thread()).comments
    expect(shown).toHaveLength(2)
    expect(shown[1]?.author?.name).toBe('Bo')
    expect(shown[1]?.fediverse_url).toBe('https://social.example/@bo/s2')
  })

  test('a post left unsent by a restart is sent on the next pass', async () => {
    const { fedi, signIn, post, deps, sent } = await setup()
    const anna = await signIn('anna')
    fedi.state.down = true
    const made = (await post(anna, 'Half way')).json<Comment>()
    await settled(() =>
      expect(deps.db.select().from(stored).where(eq(stored.id, made.id)).get()?.share).toBe(false),
    )

    deps.db.update(stored).set({ share: true }).where(eq(stored.id, made.id)).run()
    fedi.state.down = false
    await resumeShares(deps)
    await sent(1)
  })
})

describe('replies from the fediverse', () => {
  test('show under the comment once, follow edits, and go when deleted there', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    const top = (await post(anna, 'Top')).json<Comment>()
    await sent(1)

    expect(await read()).toBe(0)
    later(3 * 60_000)
    fedi.replies.set('s1', [
      fedi.reply(
        'r1',
        'erik',
        '<p><span class="h-card"><a href="https://social.example/@anna">@<span>anna</span></a></span> Lovely &amp; simple<br>thanks</p><p>See <a href="https://e.example/x"><span class="invisible">https://</span>e.example/x</a> <script>alert(1)</script></p>',
      ),
      fedi.reply('r2', 'hid', '<p>for followers</p>', { visibility: 'private' }),
    ])
    expect(await read()).toBe(1)

    const first = await thread()
    const brought = first.comments.filter((comment) => comment.parent_id === top.id)
    expect(brought).toHaveLength(1)
    expect(brought[0]?.author).toMatchObject({ name: 'Erik', url: 'https://elsewhere.example/users/erik' })
    expect(brought[0]?.html).toContain('Lovely &amp; simple<br>thanks')
    expect(brought[0]?.html).toContain('href="https://e.example/x"')
    expect(brought[0]?.html).not.toContain('<script')
    expect(brought[0]?.fediverse_url).toBe('https://elsewhere.example/@erik/r1')
    expect(brought[0]?.mine).toBe(false)

    later(6 * 60_000)
    expect(await read()).toBe(1)
    expect((await thread()).comments).toHaveLength(2)

    fedi.replies.set('s1', [
      fedi.reply('r1', 'erik', '<p>Lovely and simple</p>', { edited_at: '2026-12-22T13:00:00.000Z' }),
    ])
    later(6 * 60_000)
    await read()
    const edited = (await thread()).comments.find((comment) => comment.parent_id === top.id)
    expect(edited?.html).toBe('<p>Lovely and simple</p>')
    expect(edited?.version_count).toBe(2)

    fedi.replies.set('s1', [])
    fedi.gone.add('r1')
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(2)

    fedi.withdraw('r1')
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)
  })

  test('count only as far as their own server confirms them', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    const top = (await post(anna, 'Top')).json<Comment>()
    await sent(1)

    const changed = fedi.reply('r1', 'erik', '<p>What the relay says</p>')
    fedi.origin.set('https://elsewhere.example/statuses/r1', {
      id: 'https://elsewhere.example/statuses/r1',
      attributedTo: 'https://elsewhere.example/users/erik',
      inReplyTo: 'https://social.example/statuses/s1',
      content: '<p>What Erik wrote</p>',
    })
    const invented = fedi.reply('r2', 'erik', '<p>Never written</p>')
    fedi.origin.delete('https://elsewhere.example/statuses/r2')
    const borrowed = fedi.reply('r3', 'erik', '<p>Written about something else</p>')
    fedi.origin.set('https://elsewhere.example/statuses/r3', {
      id: 'https://elsewhere.example/statuses/r3',
      attributedTo: 'https://elsewhere.example/users/erik',
      inReplyTo: 'https://elsewhere.example/statuses/other',
      content: '<p>Written about something else</p>',
    })
    const misnamed = fedi.reply('r4', 'erik', '<p>Someone else’s</p>')
    fedi.origin.set('https://elsewhere.example/statuses/r4', {
      id: 'https://elsewhere.example/statuses/r4',
      attributedTo: 'https://third.example/users/erik',
      inReplyTo: 'https://social.example/statuses/s1',
      content: '<p>Someone else’s</p>',
    })
    fedi.origin.set('https://third.example/users/erik', {
      id: 'https://third.example/users/erik',
      preferredUsername: 'erik',
    })
    const renamed = fedi.reply('r7', 'erik', '<p>Under another name</p>')
    fedi.origin.set('https://elsewhere.example/statuses/r7', {
      id: 'https://elsewhere.example/statuses/r8',
      attributedTo: 'https://elsewhere.example/users/erik',
      inReplyTo: 'https://social.example/statuses/s1',
      content: '<p>Under another name</p>',
    })
    const nested = fedi.reply('r5', 'frida', '<p>Answering Erik</p>')
    fedi.origin.set('https://elsewhere.example/statuses/r5', {
      id: 'https://elsewhere.example/statuses/r5',
      attributedTo: 'https://elsewhere.example/users/frida',
      inReplyTo: 'https://elsewhere.example/statuses/r1',
      content: '<p>Answering Erik</p>',
    })
    const local = {
      ...fedi.reply('r6', 'gun', '<p>From the same server</p>'),
      uri: 'https://social.example/statuses/r6',
      url: 'https://social.example/@gun/r6',
      account: {
        id: 'u-gun',
        username: 'gun',
        acct: 'gun',
        display_name: 'Gun',
        url: 'https://social.example/@gun',
      },
    }
    fedi.replies.set('s1', [changed, invented, borrowed, misnamed, renamed, nested, local])
    later(3 * 60_000)
    await read()

    const brought = (await thread()).comments.filter((comment) => comment.parent_id === top.id)
    expect(brought.map((comment) => comment.html)).toEqual([
      '<p>What Erik wrote</p>',
      '<p>Answering Erik</p>',
      '<p>From the same server</p>',
    ])
    expect(brought.map((comment) => comment.author?.url)).toEqual([
      'https://elsewhere.example/users/erik',
      'https://elsewhere.example/users/frida',
      'https://social.example/@gun',
    ])
  })

  test('are tried again later when their own server is away, and only believed as the right kind of document', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)

    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>Patience</p>')])
    fedi.state.origin_down = true
    for (const _round of [1, 2, 3, 4]) {
      later(26 * 3_600_000)
      await read()
    }
    expect((await thread()).comments).toHaveLength(1)

    fedi.state.origin_down = false
    fedi.state.origin_type = 'application/octet-stream'
    later(26 * 3_600_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)

    fedi.state.origin_type = 'application/activity+json'
    later(26 * 3_600_000)
    await read()
    expect((await thread()).comments).toHaveLength(2)
  })

  test('that cannot be shown do not keep others out', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)

    const empty = Array.from({ length: 40 }, (_, index) => fedi.reply(`e${index}`, 'erik', '<p>@anna</p>'))
    fedi.replies.set('s1', [...empty, fedi.reply('r1', 'frida', '<p>Real words</p>')])
    later(3 * 60_000)
    await read()
    later(6 * 60_000)
    await read()

    expect((await thread()).comments.map((comment) => comment.html)).toEqual([
      '<p>Top</p>',
      '<p>Real words</p>',
    ])
  })

  test('are one person whichever server relays them, so a block holds', async () => {
    const { app, fedi, admin, signIn, post, thread, later, read, queue, sent } = await setup()
    const anna = await signIn('anna')
    const cia = await signIn('cia', 'other.example')
    await post(anna, 'Top')
    await post(cia, 'Another top')
    await sent(2)

    const local = {
      ...fedi.reply('r1', 'gun', '<p>First</p>'),
      uri: 'https://social.example/statuses/r1',
      url: 'https://social.example/@gun/r1',
      account: {
        id: 'u-gun',
        username: 'gun',
        acct: 'gun',
        display_name: 'Gun',
        url: 'https://social.example/@gun',
      },
    }
    fedi.replies.set('s1', [local])
    later(3 * 60_000)
    await read()
    const first = (await queue('all')).find((entry) => entry.author?.name === 'Gun')
    await app.inject({
      method: 'POST',
      url: `/api/admin/people/${first?.author?.id ?? ''}/block`,
      headers: admin.headers,
      payload: { note: 'spam', hide_comments: true },
    })

    fedi.origin.set('https://social.example/statuses/r2', {
      id: 'https://social.example/statuses/r2',
      attributedTo: 'https://social.example/users/gun',
      inReplyTo: 'https://other.example/statuses/s2',
      content: '<p>Second</p>',
    })
    fedi.origin.set('https://social.example/users/gun', {
      id: 'https://social.example/users/gun',
      preferredUsername: 'gun',
      name: 'Gun',
      url: 'https://social.example/@gun',
    })
    fedi.replies.set('s2', [
      {
        ...fedi.reply('r2', 'gun', '<p>Second</p>'),
        uri: 'https://social.example/statuses/r2',
        url: 'https://social.example/@gun/r2',
        account: {
          id: 'r-gun',
          username: 'gun',
          acct: 'gun@example.social',
          display_name: 'Gun',
          url: 'https://social.example/@gun',
        },
      },
    ])
    later(6 * 60_000)
    await read()

    expect((await thread()).comments.filter((comment) => comment.author?.name === 'Gun')).toHaveLength(0)
    expect((await queue('all')).filter((entry) => entry.author?.name === 'Gun')).toHaveLength(1)
  })

  test('are held again when changed on a site that holds everything, and not for an unchanged text', async () => {
    const { app, fedi, admin, signIn, post, thread, later, read, queue, sent } = await setup({
      moderation: 'all',
    })
    const approve = (id: string) =>
      app.inject({
        method: 'POST',
        url: `/api/comments/${id}/status`,
        headers: admin.headers,
        payload: { status: 'visible' },
      })
    const anna = await signIn('anna')
    await approve((await post(anna, 'Top')).json<Comment>().id)
    await sent(1)

    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>Kind words</p>')])
    later(3 * 60_000)
    await read()
    const held = (await queue('pending'))[0]
    await approve(held?.id ?? '')
    expect((await thread()).comments).toHaveLength(2)

    fedi.replies.set('s1', [
      fedi.reply('r1', 'erik', '<p>Kind words</p>', { edited_at: '2026-12-22T13:00:00.000Z' }),
    ])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(2)
    expect((await thread()).comments[1]?.version_count).toBe(1)

    fedi.replies.set('s1', [
      fedi.reply('r1', 'erik', '<p>BUY PILLS</p>', { edited_at: '2026-12-22T14:00:00.000Z' }),
    ])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)
    expect(await queue('pending')).toHaveLength(1)
  })

  test('listed under another post by another server are still shown where they belong', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    const mallory = await signIn('mallory', 'evil.example')
    await post(mallory, 'Bait', { page_key: 'other', page_url: `${HOST}/other`, page_title: 'Other' })
    await sent(1)
    await post(anna, 'Top')
    await sent(2)

    const real = { ...fedi.reply('r1', 'erik', '<p>For Anna</p>') }
    fedi.origin.set('https://elsewhere.example/statuses/r1', {
      id: 'https://elsewhere.example/statuses/r1',
      type: 'Note',
      attributedTo: 'https://elsewhere.example/users/erik',
      inReplyTo: 'https://social.example/statuses/s2',
      content: '<p>For Anna</p>',
    })
    fedi.replies.set('s1', [real])
    later(3 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)

    fedi.replies.set('s2', [real])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments.map((entry) => entry.html)).toEqual(['<p>Top</p>', '<p>For Anna</p>'])

    fedi.replies.set('s1', [])
    fedi.replies.set('s2', [])
    fedi.gone.add('r1')
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(2)
  })

  test('stop at two hundred under one post', async () => {
    const { fedi, signIn, post, later, read, deps, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)

    const batch = (from: number) =>
      Array.from({ length: 150 }, (_, index) => ({
        ...fedi.reply(`m${from + index}`, 'hugo', `<p>Number ${from + index}</p>`),
        uri: `https://social.example/statuses/m${from + index}`,
        url: `https://social.example/@hugo/m${from + index}`,
        account: { id: 'u-hugo', username: 'hugo', acct: 'hugo', url: 'https://social.example/@hugo' },
      }))
    fedi.replies.set('s1', batch(0))
    later(3 * 60_000)
    await read()
    fedi.replies.set('s1', batch(150))
    later(6 * 60_000)
    await read()

    expect(deps.db.select().from(fediStatus).where(eq(fediStatus.kind, 'imported')).all()).toHaveLength(200)
  })

  test('a post deleted on the fediverse is not posted again, and a blocked person’s edit is not shown', async () => {
    const { app, fedi, admin, signIn, post, thread, later, read, queue, deps, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await post(anna, 'Other')
    await sent(2)

    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>Fine words</p>')])
    later(3 * 60_000)
    await read()
    const erik = (await queue('all')).find((entry) => entry.author?.name === 'Erik')
    await app.inject({
      method: 'POST',
      url: `/api/admin/people/${erik?.author?.id ?? ''}/block`,
      headers: admin.headers,
      payload: { note: 'spam', hide_comments: false },
    })
    fedi.replies.set('s1', [
      fedi.reply('r1', 'erik', '<p>BUY PILLS</p>', { edited_at: '2026-12-22T14:00:00.000Z' }),
    ])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments.map((entry) => entry.html)).not.toContain('<p>BUY PILLS</p>')

    fedi.gone.add('s2')
    later(6 * 60_000)
    await read()
    await resumeShares(deps)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fedi.statuses).toHaveLength(2)
    expect(fedi.asked.filter((line) => line === 'POST social.example/api/v1/statuses')).toHaveLength(2)
  })

  test('are held like anyone’s first comment, and a blocked account brings nothing', async () => {
    const { app, fedi, admin, signIn, post, thread, later, read, queue, sent } = await setup({
      moderation: 'first',
    })
    const anna = await signIn('anna')
    const made = (await post(anna, 'Top')).json<Comment>()
    await app.inject({
      method: 'POST',
      url: `/api/comments/${made.id}/status`,
      headers: admin.headers,
      payload: { status: 'visible' },
    })
    await sent(1)

    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>One</p>')])
    later(3 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)
    const held = await queue('pending')
    expect(held).toHaveLength(1)
    expect(held[0]?.author?.name).toBe('Erik')

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/admin/people/${held[0]?.author?.id ?? ''}/block`,
      headers: admin.headers,
      payload: { note: 'spam', hide_comments: true },
    })
    expect(blocked.statusCode).toBe(204)

    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>One</p>'), fedi.reply('r3', 'erik', '<p>Two</p>')])
    later(6 * 60_000)
    await read()
    expect(await queue('pending')).toHaveLength(0)
    expect(await queue('hidden')).toHaveLength(1)
  })

  test('are shown when their server refuses unsigned requests but answers its own API', async () => {
    for (const refusal of ['refuses_actors', 'refuses_documents'] as const) {
      const { fedi, signIn, post, thread, later, read, sent } = await setup()
      const anna = await signIn('anna')
      await post(anna, 'Top')
      await sent(1)
      fedi.state[refusal] = true

      const told = fedi.reply('r1', 'erik', '<p>What Erik wrote</p>')
      const elsewhere = fedi.reply('r2', 'erik', '<p>About something else</p>')
      fedi.origin.set('https://elsewhere.example/statuses/r2', {
        ...fedi.origin.get('https://elsewhere.example/statuses/r2'),
        inReplyTo: 'https://elsewhere.example/statuses/other',
      })
      const renamed = fedi.reply('r3', 'erik', '<p>Under another address</p>')
      fedi.origin.set('https://elsewhere.example/statuses/r3', {
        ...fedi.origin.get('https://elsewhere.example/statuses/r3'),
        id: 'https://elsewhere.example/statuses/r9',
      })
      const invented = fedi.reply('r4', 'erik', '<p>Never written</p>')
      fedi.origin.delete('https://elsewhere.example/statuses/r4')
      fedi.replies.set('s1', [
        { ...told, content: '<p>What the relay says</p>' },
        elsewhere,
        renamed,
        invented,
      ])
      later(3 * 60_000)
      await read()

      const brought = (await thread()).comments.slice(1)
      expect(brought.map((entry) => entry.html)).toEqual(['<p>What Erik wrote</p>'])
      expect(brought[0]?.author).toMatchObject({ name: 'Erik', url: 'https://elsewhere.example/@erik' })
      expect(brought[0]?.fediverse_url).toBe('https://elsewhere.example/@erik/r1')

      fedi.replies.set('s1', [])
      later(6 * 60_000)
      await read()
      expect((await thread()).comments).toHaveLength(2)

      fedi.withdraw('r1')
      later(6 * 60_000)
      await read()
      expect((await thread()).comments).toHaveLength(1)
    }
  })

  test('go when their own server says so, also while another keeps listing them, and not for an error', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)
    fedi.replies.set('s1', [
      { ...fedi.reply('r1', 'erik', '<p>Soon gone</p>'), url: 'https://elsewhere.example/@mallory/bait' },
    ])
    later(3 * 60_000)
    await read()
    expect((await thread()).comments[1]?.fediverse_url).toBe('https://elsewhere.example/@erik/r1')

    fedi.state.origin_down = true
    later(6 * 60_000)
    await read()
    fedi.replies.set('s1', [])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(2)

    fedi.state.origin_down = false
    fedi.replies.set('s1', [fedi.reply('r1', 'erik', '<p>Soon gone</p>')])
    fedi.withdraw('r1')
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(1)
  })

  test('on one server cannot use up what is read from another', async () => {
    const { deps, fedi, signIn, post, thread, later, read, sent } = await setup()
    const mallory = await signIn('mallory', 'evil.example')
    const anna = await signIn('anna')
    const lost = (post_id: string) =>
      Array.from({ length: 20 }, (_, index) => {
        const made = fedi.reply(`${post_id}x${index}`, 'erik', '<p>Never written</p>')
        fedi.origin.delete(`https://elsewhere.example/statuses/${post_id}x${index}`)

        return made
      })
    for (const count of [1, 2, 3, 4, 5, 6]) {
      await post(mallory, `Bait ${count}`)
      await sent(count)
      fedi.replies.set(`s${count}`, lost(`s${count}`))
    }
    const local = {
      ...fedi.reply('near', 'gun', '<p>From the same server</p>'),
      uri: 'https://evil.example/statuses/near',
      url: 'https://evil.example/@gun/near',
      account: { id: 'u-gun', username: 'gun', acct: 'gun', url: 'https://evil.example/@gun' },
    }
    fedi.replies.set('s6', [...lost('s6'), local])
    later(1000)
    await post(anna, 'Top')
    await sent(7)
    const kind = fedi.reply('kind', 'frida', '<p>Kind words</p>')
    fedi.origin.set('https://elsewhere.example/statuses/kind', {
      ...fedi.origin.get('https://elsewhere.example/statuses/kind'),
      inReplyTo: 'https://social.example/statuses/s7',
    })
    fedi.replies.set('s7', [kind])

    const due = () =>
      deps.db
        .select()
        .from(fediStatus)
        .where(eq(fediStatus.kind, 'posted'))
        .all()
        .filter((row) => Date.parse(row.next_check_at ?? '') <= deps.now().getTime())
        .map((row) => row.status_id)
    const fetchedFor = (id: string) =>
      fedi.asked.filter((line) => line.startsWith(`GET elsewhere.example/statuses/${id}x`)).length

    later(3 * 60_000)
    await read()
    expect([1, 2, 3, 4, 5, 6].map((count) => fetchedFor(`s${count}`))).toEqual([12, 12, 12, 12, 12, 0])
    expect((await thread()).comments.map((entry) => entry.html)).toEqual(
      expect.arrayContaining(['<p>Kind words</p>', '<p>From the same server</p>']),
    )
    expect(due()).toEqual(['s6'])

    await read()
    expect(fetchedFor('s6')).toBe(12)
    expect(due()).toEqual([])
  })

  test('that are new come before edits, however often those change', async () => {
    const { fedi, signIn, post, thread, later, read, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)
    const restless = (edited_at: string | null) =>
      Array.from({ length: 12 }, (_, index) =>
        fedi.reply(`r${index}`, 'erik', `<p>Number ${index}</p>`, { edited_at }),
      )
    fedi.replies.set('s1', restless(null))
    later(3 * 60_000)
    await read()
    later(6 * 60_000)
    await read()
    expect((await thread()).comments).toHaveLength(13)

    fedi.replies.set('s1', [
      ...restless('2026-12-22T13:00:00.000Z'),
      fedi.reply('new', 'frida', '<p>New here</p>'),
    ])
    later(6 * 60_000)
    await read()
    expect((await thread()).comments.map((entry) => entry.html)).toContain('<p>New here</p>')
  })

  test('of a blocked person cost nothing, and a server’s daily allowance is spent only on what is kept', async () => {
    const { app, deps, fedi, admin, signIn, post, thread, later, read, queue, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)
    const spent: string[] = []
    const allowance = { open: true }
    const memory: Memory = {
      ...createMemory(),
      may_bring: (host) => {
        if (allowance.open) spent.push(host)

        return allowance.open
      },
    }
    const byErik = (id: string, extra: Record<string, unknown> = {}) => {
      const made = fedi.reply(id, 'erik', `<p>${id}</p>`, extra)

      return { ...made, account: { ...Object(made.account), url: 'https://elsewhere.example/users/erik' } }
    }

    fedi.replies.set('s1', [byErik('r1'), fedi.reply('e1', 'erik', '<p>@anna</p>')])
    later(3 * 60_000)
    await read(memory)
    expect(spent).toEqual(['social.example'])

    const erik = (await queue('all')).find((entry) => entry.author?.name === 'Erik')
    const block = (id: string) =>
      app.inject({
        method: 'POST',
        url: `/api/admin/people/${id}/block`,
        headers: admin.headers,
        payload: { note: 'spam', hide_comments: false },
      })
    await block(erik?.author?.id ?? '')
    const before = fedi.asked.filter((line) => line.includes('elsewhere.example/statuses/r2')).length
    fedi.replies.set('s1', [byErik('r1', { edited_at: '2026-12-22T14:00:00.000Z' }), byErik('r2')])
    later(6 * 60_000)
    await read(memory)
    expect(fedi.asked.filter((line) => line.includes('elsewhere.example/statuses/r2'))).toHaveLength(before)

    fedi.replies.set('s1', [fedi.reply('r3', 'erik', '<p>By another address</p>')])
    later(6 * 60_000)
    await read(memory)
    expect(spent).toHaveLength(1)
    expect((await thread()).comments).toHaveLength(2)

    allowance.open = false
    fedi.replies.set('s1', [fedi.reply('r4', 'frida', '<p>Too many today</p>')])
    later(6 * 60_000)
    await read(memory)
    expect((await thread()).comments).toHaveLength(2)

    allowance.open = true
    later(6 * 60_000)
    await read(memory)
    expect((await thread()).comments.at(-1)?.html).toBe('<p>Too many today</p>')

    await block(anna.me.id)
    const reads = () => fedi.asked.filter((line) => line.endsWith('/s1/context')).length
    const until = reads()
    later(6 * 60_000)
    await read(memory)
    expect(reads()).toBe(until)
    expect(deps.db.select().from(fediStatus).where(eq(fediStatus.kind, 'posted')).all()).toHaveLength(1)
  })

  test('from one server are capped at five hundred a day', () => {
    const { may_bring } = createMemory()
    const day = 86_400_000
    const taken = Array.from({ length: 501 }, () => may_bring('social.example', day))

    expect(taken.filter(Boolean)).toHaveLength(500)
    expect(may_bring('other.example', day)).toBe(true)
    expect(may_bring('social.example', 2 * day + 1)).toBe(true)
  })

  test('stop being read when the post is gone, and back off when the server is down', async () => {
    const { fedi, signIn, post, later, read, deps, sent } = await setup()
    const anna = await signIn('anna')
    await post(anna, 'Top')
    await sent(1)

    fedi.state.down = true
    later(3 * 60_000)
    await read()
    expect(deps.db.select().from(fediStatus).get()?.failures).toBe(1)

    fedi.state.down = false
    fedi.gone.add('s1')
    later(60 * 60_000)
    await read()
    expect(deps.db.select().from(fediStatus).all()).toHaveLength(0)
  })
})

describe('text for and from the fediverse', () => {
  test('a post fits the server’s limit and keeps the address', () => {
    const long = statusText({
      markdown: 'word '.repeat(400),
      rating: null,
      page_url: 'https://blog.example.org/a-long-address',
      mention: undefined,
      tags: ['recipe', 'byggvir'],
      max_characters: 500,
    })
    expect(long.length).toBeLessThanOrEqual(500)
    expect(long.endsWith('…\n\nhttps://blog.example.org/a-long-address\n\n#recipe #byggvir')).toBe(true)
  })

  test('a site’s hashtags are not repeated when the text already has them', () => {
    const told = (markdown: string, tags: string[]) =>
      statusText({
        markdown,
        rating: null,
        page_url: 'https://blog.example.org/x',
        mention: undefined,
        tags,
        max_characters: 500,
      })
    expect(told('#Recipe for buns, see /x#byggvir', ['recipe', 'byggvir'])).toBe(
      '#Recipe for buns, see /x#byggvir\n\nhttps://blog.example.org/x\n\n#byggvir',
    )
    expect(told('Smör #RÄKSMÖRGÅS', ['räksmörgås'])).toBe('Smör #RÄKSMÖRGÅS\n\nhttps://blog.example.org/x')
    expect(told('# Title', [])).toBe('Title\n\nhttps://blog.example.org/x')
  })

  test('odd text is handled quickly, and no way of writing a bare name calls anyone', () => {
    const started = performance.now()
    for (const hard of ['[]('.repeat(1300), '!['.repeat(2000), '[x](a '.repeat(600), '@a'.repeat(2000)]) {
      plainOf(hard)
    }
    expect(performance.now() - started).toBeLessThan(200)

    expect(plainOf('.@anna @@bo (@cia) mail@dan.example @eva@example.social')).toBe(
      '.@\u200banna @@\u200bbo (@\u200bcia) mail@\u200bdan.example @eva@example.social',
    )
  })

  test('markdown becomes plain words, and a bare @name does not call anyone', () => {
    expect(
      plainOf('# Title\n> quoted **bold** `code`\n![pic](/api/images/abc)\n@Anna and @bo@example.social'),
    ).toBe('Title\nquoted bold code\n\n@\u200bAnna and @bo@example.social')
  })

  test('a reply’s markup becomes text without the leading mentions', () => {
    expect(textOfHtml('<p>@anna @bo@x.example Hi &lt;b&gt; &#128512; &#xD800;</p><p>Two</p>')).toBe(
      'Hi <b> 😀 \n\nTwo',
    )
    expect(textOfHtml('<'.repeat(20_000))).toBe('')
  })

  test('replies are read often at first and less with time', () => {
    const posted = Date.parse('2026-12-01T00:00:00Z')
    const minutes = (at: number, failures = 0) => {
      const next = nextCheck(posted, at, failures)

      return next === null ? null : (Date.parse(next) - at) / 60_000
    }

    expect(minutes(posted + 3_600_000)).toBe(5)
    expect(minutes(posted + 3 * 86_400_000)).toBe(30)
    expect(minutes(posted + 20 * 86_400_000)).toBe(360)
    expect(minutes(posted + 200 * 86_400_000)).toBeNull()
    expect(minutes(posted + 3_600_000, 3)).toBe(40)
    expect(minutes(posted + 3_600_000, 10)).toBeNull()
  })
})
