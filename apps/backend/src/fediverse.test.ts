import type { Comment, ModerationList, Session, Thread } from '@oratorium/shared'

import { eq } from 'drizzle-orm'
import { describe, expect, test, vi } from 'vitest'

import type { Deps } from './deps.ts'

import { fediLink, fediStatus } from './db/schema.ts'
import { checkReplies, nextCheck, textOfHtml } from './services/fedi-replies.ts'
import { plainOf, statusText } from './services/fediverse.ts'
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

  const through = async (name: string, server: string, who?: Who) => {
    const { ticket, state } = await ticketFor(who)
    const onward = await app.inject({
      url: `/auth/start/mastodon?state=${state}&server=${encodeURIComponent(server)}`,
    })
    const done = await app.inject({ url: `/auth/mastodon/callback?state=${state}&code=${name}` })
    const code = /data-pass="[^."]+\.([^"]+)"/.exec(done.body)?.[1] ?? ''
    const claimed = await app.inject({
      method: 'POST',
      url: '/api/auth/claim',
      headers: { origin: HOST },
      payload: { ticket, code },
    })

    return { onward, done, claimed }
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

  const read = () => checkReplies(made.deps, () => true)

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

  return { ...made, fedi, admin, through, signIn, post, thread, later, read, queue, warnings, sent }
}

describe('signing in with a fediverse account', () => {
  test('asks for the server, introduces itself once and remembers the account', async () => {
    const { app, fedi, through, signIn, deps } = await setup()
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

    const odd = await app.inject({ url: `/auth/start/mastodon?state=${state}&server=localhost` })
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
    const { app, fedi } = await setup({}, { public_host: () => Promise.resolve(false) })
    const ticket = await app.inject({
      method: 'POST',
      url: '/api/auth/tickets',
      headers: { origin: HOST },
      payload: { site_id: 'blog' },
    })
    const { state } = ticket.json<{ state: string }>()
    const refused = await app.inject({ url: `/auth/start/mastodon?state=${state}&server=intranet.example` })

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
    expect(fedi.statuses[1]?.status.startsWith('@\u200bAnna thanks')).toBe(true)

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
    fedi.replies.set('s1', [changed, invented, borrowed, misnamed, nested, local])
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
      max_characters: 500,
    })
    expect(long.length).toBeLessThanOrEqual(500)
    expect(long.endsWith('…\n\nhttps://blog.example.org/a-long-address')).toBe(true)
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
