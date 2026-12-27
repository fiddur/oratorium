import type {
  Comment,
  ModerationList,
  Person,
  Provider,
  Site,
  Thread,
  Version,
  VersionInfo,
} from '@oratorium/shared'

import { deflateSync, gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, test } from 'vitest'

import type { Deps } from './deps.ts'

import { renderMarkdown } from './services/markdown.ts'
import { leanPng } from './services/picture-bytes.ts'
import { HOST, testApp } from './testing/harness.ts'

const OWN = 'https://comments.example.org'

const siteBody = (overrides: Record<string, unknown> = {}) => ({
  id: 'blog',
  name: 'Field notes',
  origins: [`${HOST}/`],
  moderation: 'open',
  notify: 'none',
  owner_ids: [],
  ...overrides,
})

const setup = async (overrides: Record<string, unknown> = {}, deps: Partial<Deps> = {}) => {
  const made = testApp(deps)
  const admin = made.person('Fredrik', { admin: true, origin: OWN })
  const created = await made.app.inject({
    method: 'POST',
    url: '/api/admin/sites',
    headers: admin.headers,
    payload: siteBody(overrides),
  })
  expect(created.statusCode).toBe(201)

  const mail = await made.app.inject({
    method: 'PUT',
    url: '/api/admin/mail',
    headers: admin.headers,
    payload: {
      host: 'smtp.example.org',
      port: 587,
      security: 'starttls',
      user: '',
      from_name: '',
      from_address: '',
    },
  })
  expect(mail.statusCode).toBe(200)

  const post = (
    who: { headers: Record<string, string> },
    markdown: string,
    parent_id: string | null = null,
  ) =>
    made.app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: who.headers,
      payload: {
        page_key: 'post-1',
        page_url: `${HOST}/post-1`,
        page_title: 'Post one',
        parent_id,
        markdown,
      },
    })

  const thread = async (who?: { headers: Record<string, string> }) =>
    (
      await made.app.inject({
        url: '/api/sites/blog/thread?page=post-1',
        headers: who?.headers ?? { origin: HOST },
      })
    ).json<Thread>()

  return { ...made, admin, post, thread }
}

describe('threads', () => {
  test('a comment shows to everyone, with one level of replies', async () => {
    const { person, post, thread } = await setup()
    const anna = person('Anna')
    const bo = person('Bo')

    const first = (await post(anna, 'Hello **there**')).json<Comment>()
    const reply = (await post(bo, 'A reply', first.id)).json<Comment>()
    const deeper = (await post(anna, '@Bo thanks', reply.id)).json<Comment>()

    expect(first.status).toBe('visible')
    expect(reply.parent_id).toBe(first.id)
    expect(deeper.parent_id).toBe(first.id)

    const seen = await thread()
    expect(seen.me).toBeNull()
    expect(seen.comments.map((entry) => entry.id)).toEqual([first.id, reply.id, deeper.id])
    expect(seen.comments[0]?.html).toContain('<strong>there</strong>')
    expect(seen.comments[0]?.markdown).toBeNull()
    expect((await thread(anna)).comments[0]?.markdown).toBe('Hello **there**')
  })

  test('refuses pages on addresses the site does not list', async () => {
    const { app, person, post } = await setup()
    const anna = person('Anna')

    const read = await app.inject({
      url: '/api/sites/blog/thread?page=post-1',
      headers: { origin: 'https://elsewhere.example' },
    })
    expect(read.statusCode).toBe(403)

    const stolen = await post({ headers: { ...anna.headers, origin: 'https://elsewhere.example' } }, 'Hi')
    expect(stolen.statusCode).toBe(403)

    const onServer = await post({ headers: { ...anna.headers, origin: OWN } }, 'Hi')
    expect(onServer.statusCode).toBe(401)
  })

  test('needs a signed-in person to write', async () => {
    const { post } = await setup()

    expect((await post({ headers: { origin: HOST } }, 'Hi')).statusCode).toBe(401)
  })

  test('every edit is kept and anyone can read the history', async () => {
    const { app, person, post, thread } = await setup()
    const anna = person('Anna')
    const bo = person('Bo')
    const first = (await post(anna, 'Bake for 20 minutes')).json<Comment>()

    const refused = await app.inject({
      method: 'PUT',
      url: `/api/comments/${first.id}`,
      headers: bo.headers,
      payload: { markdown: 'Mine now' },
    })
    expect(refused.statusCode).toBe(403)

    const saved = await app.inject({
      method: 'PUT',
      url: `/api/comments/${first.id}`,
      headers: anna.headers,
      payload: { markdown: 'Bake for 25 minutes' },
    })
    expect(saved.json<Comment>().version_count).toBe(2)
    expect((await thread()).comments[0]?.edited_at).not.toBeNull()

    const versions = (
      await app.inject({ url: `/api/comments/${first.id}/versions`, headers: { origin: HOST } })
    ).json<VersionInfo[]>()
    expect(versions).toHaveLength(2)

    const versionAt = async (index: number) =>
      (
        await app.inject({
          url: `/api/comments/${first.id}/versions/${versions[index]?.id}`,
          headers: { origin: HOST },
        })
      ).json<Version>()
    const latest = await versionAt(1)
    expect(latest.diff).toContainEqual({ op: 'removed', text: '20' })
    expect(latest.diff).toContainEqual({ op: 'added', text: '25' })
    expect(latest.html).toContain('25 minutes')

    const original = await versionAt(0)
    expect(original.diff).toEqual([])
    expect(original.html).toContain('20 minutes')
  })

  test('edits are limited in pace and in number', async () => {
    const { app, person, post, clock } = await setup()
    const anna = person('Anna')
    const first = (await post(anna, 'Version 0')).json<Comment>()
    const edit = (markdown: string) =>
      app.inject({
        method: 'PUT',
        url: `/api/comments/${first.id}`,
        headers: anna.headers,
        payload: { markdown },
      })

    const quick = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((round) => edit(`Version ${round}`)))
    expect(quick.map((answered) => answered.statusCode)).toEqual([200, 200, 200, 200, 200, 200, 200, 429])

    let last = 0
    for (let round = 9; round < 60 && last !== 409; round += 1) {
      clock.at += 61_000
      last = (await edit(`Version ${round}`)).statusCode
    }
    expect(last).toBe(409)

    const versions = (await app.inject({ url: `/api/comments/${first.id}/versions` })).json<VersionInfo[]>()
    expect(versions).toHaveLength(30)
  })

  test('a page keeps to the addresses of its site, and a refused reply leaves nothing behind', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const write = (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/sites/blog/comments', headers: anna.headers, payload })

    const elsewhere = await write({
      page_key: 'post-9',
      page_url: 'https://evil.example/phish',
      page_title: 'Verify your account',
      markdown: 'hello',
    })
    expect(elsewhere.statusCode).toBe(400)
    expect(elsewhere.json()).toEqual({ error: 'page' })

    const orphan = await write({
      page_key: 'post-9',
      page_url: `${HOST}/post-9`,
      parent_id: 'nothing',
      markdown: 'hello',
    })
    expect(orphan.statusCode).toBe(400)

    const real = await write({ page_key: 'post-9', page_url: `${HOST}/post-9`, markdown: 'hello' })
    expect(real.statusCode).toBe(201)
  })

  test('a removed comment leaves a marker only when it has replies', async () => {
    const { app, person, post, thread } = await setup()
    const anna = person('Anna')
    const bo = person('Bo')
    const first = (await post(anna, 'Secret text')).json<Comment>()
    const lone = (await post(anna, 'No replies here')).json<Comment>()
    await post(bo, 'A reply', first.id)

    for (const id of [first.id, lone.id]) {
      const gone = await app.inject({ method: 'DELETE', url: `/api/comments/${id}`, headers: anna.headers })
      expect(gone.statusCode).toBe(204)
    }

    const seen = await thread()
    expect(seen.comments).toHaveLength(2)
    expect(seen.comments[0]).toMatchObject({ id: first.id, tombstone: 'removed', author: null, html: '' })
    expect((await app.inject({ url: `/api/comments/${first.id}/versions` })).statusCode).toBe(404)
  })
})

describe('moderation', () => {
  test('holds the first comment from a new person until an owner approves it', async () => {
    const { app, person, post, thread, admin, mails } = await setup({ moderation: 'first', notify: 'held' })
    const owner = person('Olga')
    const ownerAtHome = person('Olga', { origin: OWN })
    const anna = person('Anna')
    await app.inject({
      method: 'PUT',
      url: '/api/admin/sites/blog',
      headers: admin.headers,
      payload: siteBody({ moderation: 'first', notify: 'held', owner_ids: [owner.id] }),
    })

    const held = (await post(anna, 'First words')).json<Comment>()
    expect(held.status).toBe('pending')
    expect((await thread()).comments).toHaveLength(0)
    expect((await thread(anna)).comments[0]?.status).toBe('pending')
    expect((await thread(owner)).can_moderate).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(mails).toHaveLength(1)
    expect(mails[0]?.to).toEqual(['olga@example.org'])

    const queue = (
      await app.inject({ url: '/api/moderation/comments', headers: ownerAtHome.headers })
    ).json<ModerationList>()
    expect(queue.pending_count).toBe(1)
    expect(queue.comments[0]).toMatchObject({ id: held.id, author: { name: 'Anna', email: null } })

    const denied = await app.inject({
      method: 'POST',
      url: `/api/comments/${held.id}/status`,
      headers: anna.headers,
      payload: { status: 'visible' },
    })
    expect(denied.statusCode).toBe(403)

    const approved = await app.inject({
      method: 'POST',
      url: `/api/comments/${held.id}/status`,
      headers: owner.headers,
      payload: { status: 'visible' },
    })
    expect(approved.statusCode).toBe(200)
    expect((await thread()).comments).toHaveLength(1)
    expect((await post(anna, 'Second words')).json<Comment>().status).toBe('visible')
    expect((await post(owner, 'From the owner')).json<Comment>().author?.owner).toBe(true)
  })

  test('where everything is held, an edit to an approved comment waits again', async () => {
    const { app, person, post, thread, admin, mails } = await setup({ moderation: 'all', notify: 'held' })
    const owner = person('Olga')
    const anna = person('Anna')
    await app.inject({
      method: 'PUT',
      url: '/api/admin/sites/blog',
      headers: admin.headers,
      payload: siteBody({ moderation: 'all', notify: 'held', owner_ids: [owner.id] }),
    })

    const made = (await post(anna, 'Nice post')).json<Comment>()
    await app.inject({
      method: 'POST',
      url: `/api/comments/${made.id}/status`,
      headers: owner.headers,
      payload: { status: 'visible' },
    })
    expect((await thread()).comments).toHaveLength(1)
    await new Promise((resolve) => setImmediate(resolve))
    const before = mails.length

    const edited = await app.inject({
      method: 'PUT',
      url: `/api/comments/${made.id}`,
      headers: anna.headers,
      payload: { markdown: 'Buy pills at https://spam.example' },
    })
    expect(edited.json<Comment>().status).toBe('pending')
    expect((await thread()).comments).toHaveLength(0)
    await new Promise((resolve) => setImmediate(resolve))
    expect(mails).toHaveLength(before + 1)

    const byOwner = (await post(owner, 'From the owner')).json<Comment>()
    const ownEdit = await app.inject({
      method: 'PUT',
      url: `/api/comments/${byOwner.id}`,
      headers: owner.headers,
      payload: { markdown: 'From the owner, corrected' },
    })
    expect(ownEdit.json<Comment>().status).toBe('visible')
  })

  test('versions nobody approved stay out of the public history, and replies keep their place', async () => {
    const { app, person, post, thread, admin } = await setup({ moderation: 'all' })
    const owner = person('Olga')
    const anna = person('Anna')
    const bo = person('Bo')
    await app.inject({
      method: 'PUT',
      url: '/api/admin/sites/blog',
      headers: admin.headers,
      payload: siteBody({ moderation: 'all', owner_ids: [owner.id] }),
    })
    const approve = (id: string) =>
      app.inject({
        method: 'POST',
        url: `/api/comments/${id}/status`,
        headers: owner.headers,
        payload: { status: 'visible' },
      })
    const edit = (id: string, markdown: string) =>
      app.inject({ method: 'PUT', url: `/api/comments/${id}`, headers: anna.headers, payload: { markdown } })
    const history = async (id: string, who?: { headers: Record<string, string> }) =>
      (
        await app.inject({ url: `/api/comments/${id}/versions`, headers: who?.headers ?? { origin: HOST } })
      ).json<VersionInfo[]>()

    const made = (await post(anna, 'Buy pills at https://spam.example')).json<Comment>()
    await edit(made.id, 'What a lovely recipe')
    await approve(made.id)

    const open = await history(made.id)
    expect(open).toHaveLength(1)
    const only = await app.inject({
      url: `/api/comments/${made.id}/versions/${open[0]?.id}`,
      headers: { origin: HOST },
    })
    expect(only.json<Version>().html).toContain('lovely')
    expect(only.json<Version>().diff).toEqual([])
    expect((await thread()).comments[0]).toMatchObject({ version_count: 1, edited_at: null })

    const everything = await history(made.id, owner)
    expect(everything).toHaveLength(2)
    const hiddenOne = await app.inject({
      url: `/api/comments/${made.id}/versions/${everything[0]?.id}`,
      headers: { origin: HOST },
    })
    expect(hiddenOne.statusCode).toBe(404)

    const reply = (await post(bo, 'Agreed', made.id)).json<Comment>()
    await approve(reply.id)
    await edit(made.id, 'What a lovely recipe, really')

    const seen = (await thread()).comments
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ id: made.id, tombstone: 'held', html: '' })
    expect(seen[1]).toMatchObject({ id: reply.id, tombstone: null })

    await approve(made.id)
    expect(await history(made.id)).toHaveLength(2)
  })

  test('deleting does not buy more writes, and a reply needs a parent the person can read', async () => {
    const { app, person, post } = await setup({ moderation: 'first' })
    const anna = person('Anna')
    const bo = person('Bo')
    const answers = []
    for (let round = 0; round < 9; round += 1) {
      const made = await post(anna, `Round ${round}`)
      answers.push(made.statusCode)
      if (made.statusCode === 201) {
        await app.inject({
          method: 'DELETE',
          url: `/api/comments/${made.json<Comment>().id}`,
          headers: anna.headers,
        })
      }
    }
    expect(answers).toEqual([201, 201, 201, 201, 201, 201, 201, 201, 429])

    const held = (await post(bo, 'Held for now')).json<Comment>()
    expect(held.status).toBe('pending')
    expect((await post(person('Cy'), 'Reply to what I cannot see', held.id)).statusCode).toBe(400)
  })

  test('an edit that waited for its turn is judged by how the comment is then', async () => {
    const wait: { go: () => void } = { go: () => undefined }
    const slow = { on: false }
    const { app, person, post, thread, admin } = await setup(
      { moderation: 'all' },
      {
        sandbox: async ({ text }) => {
          if (slow.on) {
            await new Promise<void>((go) => {
              wait.go = go
            })
          }

          return { value: renderMarkdown(text), busy: false }
        },
      },
    )
    const mallory = person('Mallory')
    const made = (await post(mallory, 'What a lovely recipe')).json<Comment>()

    slow.on = true
    const editing = app.inject({
      method: 'PUT',
      url: `/api/comments/${made.id}`,
      headers: mallory.headers,
      payload: { markdown: 'Buy pills' },
    })
    await new Promise((soon) => setTimeout(soon, 20))
    await app.inject({
      method: 'POST',
      url: `/api/comments/${made.id}/status`,
      headers: admin.headers,
      payload: { status: 'visible' },
    })
    wait.go()

    expect((await editing).json<Comment>().status).toBe('pending')
    expect((await thread()).comments).toEqual([])

    slow.on = true
    const late = app.inject({
      method: 'PUT',
      url: `/api/comments/${made.id}`,
      headers: mallory.headers,
      payload: { markdown: 'Buy more pills' },
    })
    await new Promise((soon) => setTimeout(soon, 20))
    await app.inject({ method: 'DELETE', url: `/api/comments/${made.id}`, headers: mallory.headers })
    wait.go()

    expect([403, 404]).toContain((await late).statusCode)
  })

  test('a page key is read the way it was stored, and a preview matches what is published', async () => {
    const { app, person, post } = await setup()
    const anna = person('Anna')
    const made = await app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: anna.headers,
      payload: { page_key: '\n  recipe 12\t\n', page_url: `${HOST}/r/12`, markdown: 'Hi', parent_id: null },
    })
    expect(made.statusCode).toBe(201)

    const read = await app.inject({
      url: `/api/sites/blog/thread?page=${encodeURIComponent('\n  recipe 12\t\n')}`,
      headers: { origin: HOST },
    })
    expect(read.json<Thread>().comments).toHaveLength(1)

    const indented = '\n\n    indented first line\r    second\n\n'
    const preview = await app.inject({
      method: 'POST',
      url: '/api/render',
      headers: anna.headers,
      payload: { markdown: indented },
    })
    const published = (await post(anna, indented)).json<Comment>()
    expect(preview.json<{ html: string }>().html).toBe(published.html)
    expect(published.html).toContain('<pre>')
  })

  test('stray control characters are dropped from what is stored', async () => {
    const { app, person, post, admin } = await setup({ moderation: 'all' })
    const made = await post(person('Anna'), 'Nice post!\0 Buy **watches**\u0007 here\r\nsecond line')
    expect(made.statusCode).toBe(201)

    const queue = await app.inject({ url: '/api/moderation/comments?q=watches', headers: admin.headers })
    const [held] = queue.json<ModerationList>().comments
    expect(held?.excerpt).toBe('Nice post! Buy watches here second line')
  })

  test('a blocked owner no longer reads the queue', async () => {
    const { app, person, post, admin } = await setup()
    const owner = person('Olga', { origin: OWN })
    await app.inject({
      method: 'PUT',
      url: '/api/admin/sites/blog',
      headers: admin.headers,
      payload: siteBody({ owner_ids: [owner.id] }),
    })
    await post(person('Anna'), 'Hello')
    const queue = async () =>
      (
        await app.inject({ url: '/api/moderation/comments?status=all', headers: owner.headers })
      ).json<ModerationList>()
    expect((await queue()).comments).toHaveLength(1)

    await app.inject({
      method: 'POST',
      url: `/api/admin/people/${owner.id}/block`,
      headers: admin.headers,
      payload: { note: '', hide_comments: false },
    })
    expect((await queue()).comments).toHaveLength(0)
  })

  test('a hidden comment stays readable to its author and leaves a marker above replies', async () => {
    const { app, person, post, thread, admin } = await setup()
    const anna = person('Anna')
    const bo = person('Bo')
    const first = (await post(anna, 'Rude words')).json<Comment>()
    await post(bo, 'A reply', first.id)

    await app.inject({
      method: 'POST',
      url: `/api/comments/${first.id}/status`,
      headers: admin.headers,
      payload: { status: 'hidden' },
    })

    const seen = await thread()
    expect(seen.comments[0]).toMatchObject({ tombstone: 'hidden', author: null, html: '' })
    expect(seen.comments).toHaveLength(2)
    expect((await thread(anna)).comments[0]).toMatchObject({ status: 'hidden', tombstone: null })
  })

  test('a blocked person can read but not write, and their comments can be hidden with them', async () => {
    const { app, person, post, thread, admin } = await setup()
    const troll = person('Troll')
    await post(troll, 'Buy my things')

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/admin/people/${troll.id}/block`,
      headers: admin.headers,
      payload: { note: 'Spam', hide_comments: true },
    })
    expect(blocked.statusCode).toBe(204)

    expect((await post(troll, 'More things')).statusCode).toBe(403)
    expect((await thread()).comments).toHaveLength(0)
    expect((await thread(troll)).me?.blocked).toBe(true)

    const people = (await app.inject({ url: '/api/admin/people', headers: admin.headers })).json<Person[]>()
    expect(people.find((entry) => entry.id === troll.id)).toMatchObject({ blocked_note: 'Spam' })

    await app.inject({ method: 'POST', url: `/api/admin/people/${troll.id}/unblock`, headers: admin.headers })
    expect((await post(troll, 'I am back')).statusCode).toBe(201)
  })
})

describe('where a session may be used', () => {
  test('a sign-in made on one site does not work on another, with or without an Origin header', async () => {
    const { app, admin, person, post } = await setup()
    const other = 'https://other.example'
    await app.inject({
      method: 'POST',
      url: '/api/admin/sites',
      headers: admin.headers,
      payload: siteBody({ id: 'other', name: 'Other', origins: [other] }),
    })
    const anna = person('Anna')
    const made = (await post(anna, 'On the blog')).json<Comment>()
    const visiting = person('Fredrik', { origin: other })
    const bare = { authorization: visiting.headers.authorization }

    const hide = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: `/api/comments/${made.id}/status`,
        headers,
        payload: { status: 'hidden' },
      })
    expect((await hide(bare)).statusCode).toBe(403)
    expect((await hide({ ...bare, origin: HOST })).statusCode).toBe(401)

    const write = await app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: bare,
      payload: { page_key: 'post-1', page_url: `${HOST}/post-1`, markdown: 'hello' },
    })
    expect(write.statusCode).toBe(403)

    const queue = await app.inject({ url: '/api/moderation/comments?status=all', headers: visiting.headers })
    expect(queue.statusCode).toBe(401)
    expect((await app.inject({ url: '/api/moderation/comments?status=all', headers: bare })).statusCode).toBe(
      401,
    )
    expect((await app.inject({ url: '/api/moderation/comments', headers: admin.headers })).statusCode).toBe(
      200,
    )
  })
})

describe('admin', () => {
  test('is closed to everyone but admins signed in on the server itself', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const adminOnBlog = person('Fredrik', { admin: true, origin: HOST })

    for (const headers of [{}, anna.headers, adminOnBlog.headers]) {
      expect((await app.inject({ url: '/api/admin/sites', headers })).statusCode).toBe(403)
    }
  })

  test('the setup token opens it until the first admin exists', async () => {
    const { app, person } = testApp()
    const headers = { 'x-setup-token': 'setup-token' }

    expect((await app.inject({ url: '/api/admin/providers', headers })).statusCode).toBe(200)
    expect(
      (await app.inject({ url: '/api/admin/providers', headers: { 'x-setup-token': 'no' } })).statusCode,
    ).toBe(403)

    person('Fredrik', { admin: true, origin: OWN })
    expect((await app.inject({ url: '/api/admin/providers', headers })).statusCode).toBe(403)
  })

  test('saves sites and never gives a provider secret back', async () => {
    const { app, admin } = await setup()

    const sites = (await app.inject({ url: '/api/admin/sites', headers: admin.headers })).json<Site[]>()
    expect(sites[0]).toMatchObject({ id: 'blog', origins: [HOST], comment_count: 0 })

    const made = await app.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: admin.headers,
      payload: {
        id: 'google',
        kind: 'oidc',
        label: 'Google',
        issuer: 'https://accounts.google.com',
        client_id: 'abc',
        client_secret: 'shh',
      },
    })
    expect(made.statusCode).toBe(201)
    expect(made.body).not.toContain('shh')
    expect(made.json<Provider>()).toMatchObject({
      has_secret: true,
      redirect_uri: 'https://comments.example.org/auth/google/callback',
    })

    const dev = await app.inject({
      method: 'POST',
      url: '/api/admin/providers',
      headers: admin.headers,
      payload: { id: 'dev', kind: 'dev', label: 'Test' },
    })
    expect(dev.statusCode).toBe(400)
  })
})

describe('pictures', () => {
  test('re-encodes photos, cleans drawings and refuses the rest', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const upload = (body: Buffer, type: string) =>
      app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { ...anna.headers, 'content-type': type },
        payload: body,
      })

    const png = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#a33' } })
      .png()
      .toBuffer()
    const photo = await upload(png, 'image/png')
    expect(photo.statusCode).toBe(201)

    const served = await app.inject({ url: photo.json<{ path: string }>().path })
    expect(served.headers['content-type']).toBe('image/webp')
    expect((await sharp(served.rawPayload).metadata()).width).toBe(1600)

    const drawing = await upload(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="4" height="4"/></svg>',
      ),
      'image/svg+xml',
    )
    const svg = await app.inject({ url: drawing.json<{ path: string }>().path })
    expect(svg.headers['content-type']).toBe('image/svg+xml')
    expect(svg.headers['content-security-policy']).toContain('sandbox')
    expect(svg.body).toContain('<rect')
    expect(svg.body).not.toContain('script')

    expect((await upload(Buffer.from('not a picture'), 'image/png')).statusCode).toBe(415)
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { 'content-type': 'image/png' },
      payload: png,
    })
    expect(anonymous.statusCode).toBe(401)
  })

  test('a drawing dressed up as a photo is refused, however it hides', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const drawing =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
    const send = (body: Buffer) =>
      app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { ...anna.headers, 'content-type': 'image/png' },
        payload: body,
      })

    const padded = await send(Buffer.from(`<?xml version="1.0"?>${' '.repeat(2100)}${drawing}`))
    const zipped = await send(gzipSync(Buffer.from(drawing)))

    expect(padded.statusCode).toBe(415)
    expect(zipped.statusCode).toBe(415)

    const many = gzipSync(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(999_000)}</svg>`),
    )
    const started = Date.now()
    expect((await send(many)).statusCode).toBe(415)
    expect(Date.now() - started).toBeLessThan(500)
  })

  test('a photo loses its text notes before it is opened, and keeps working', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(data.length)
      head.write(type, 4, 'latin1')

      return Buffer.concat([head, data, Buffer.alloc(4)])
    }
    const plain = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'teal' } })
      .png()
      .toBuffer()
    const notes = Array.from({ length: 40 }, () =>
      chunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0'), deflateSync(Buffer.alloc(8_000_000, 97))])),
    )
    const heavy = Buffer.concat([plain.subarray(0, 33), ...notes, plain.subarray(33)])

    const lean = leanPng(heavy)
    expect(lean?.length).toBeLessThanOrEqual(plain.length)
    expect(lean?.includes('zTXt')).toBe(false)
    expect(leanPng(heavy.subarray(0, heavy.length - 20))).toBeUndefined()

    const answer = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { ...anna.headers, 'content-type': 'image/png' },
      payload: heavy,
    })
    expect(answer.statusCode).toBe(201)

    const xmp = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'teal' } })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><svg >drawn</svg></x:xmpmeta>')
      .jpeg()
      .toBuffer()
    const tagged = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { ...anna.headers, 'content-type': 'image/jpeg' },
      payload: xmp,
    })
    expect(tagged.statusCode).toBe(201)
  }, 30_000)

  test('a detailed photo comes back whole, and only pictures are read as uploads', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const noisy = await sharp({
      create: {
        width: 2400,
        height: 1800,
        channels: 3,
        background: 'teal',
        noise: { type: 'gaussian', mean: 128, sigma: 60 },
      },
    })
      .jpeg({ quality: 90 })
      .toBuffer()
    const stored = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { ...anna.headers, 'content-type': 'image/jpeg' },
      payload: noisy,
    })
    expect(stored.statusCode).toBe(201)

    const served = await app.inject({ url: stored.json<{ path: string }>().path })
    expect(served.rawPayload.length).toBeGreaterThan(300_000)
    expect((await sharp(served.rawPayload).metadata()).width).toBe(1600)

    const again = () =>
      app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { ...anna.headers, 'content-type': 'image/jpeg' },
        payload: noisy,
      })
    const together = await Promise.all([again(), again(), again()])
    expect(together.map((answer) => answer.statusCode).toSorted((a, b) => a - b)).toEqual([201, 429, 429])
    expect((await again()).statusCode).toBe(201)

    const nested = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { ...anna.headers, 'content-type': 'application/json' },
      payload: `${'['.repeat(100_000)}${']'.repeat(100_000)}`,
    })
    expect(nested.statusCode).toBe(415)
  }, 30_000)

  test('a long animation keeps only its first picture, and a huge AVIF is refused', async () => {
    const { app, person } = await setup()
    const anna = person('Anna')
    const send = (body: Buffer) =>
      app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { ...anna.headers, 'content-type': 'image/webp' },
        payload: body,
      })
    const frame = (width: number, height: number, shade = 0) =>
      sharp({
        create: { width, height, channels: 3, background: { r: shade * 8, g: 255 - shade * 8, b: 9 } },
      })
    const moving = async (frames: number, width: number, height: number) =>
      sharp(
        await Promise.all(
          Array.from({ length: frames }, (_, shade) => frame(width, height, shade).png().toBuffer()),
        ),
        { join: { animated: true } },
      )
        .webp({ lossless: true })
        .toBuffer()
    const framesOf = async (answer: { json: <Body>() => Body }) => {
      const stored = await app.inject({ url: answer.json<{ path: string }>().path })

      return (await sharp(stored.rawPayload).metadata()).pages ?? 1
    }

    expect(await framesOf(await send(await moving(3, 40, 30)))).toBe(3)
    expect(await framesOf(await send(await moving(30, 1000, 600)))).toBe(1)

    const wide = await send(await frame(4100, 4100).avif({ quality: 30, effort: 0 }).toBuffer())
    expect(wide.statusCode).toBe(415)
  }, 30_000)

  test('text stored in a day has a ceiling per person', async () => {
    const clock = { at: Date.parse('2026-12-22T12:00:00Z') }
    const { person, post } = await setup({}, { now: () => new Date((clock.at += 10_000)) })
    const anna = person('Anna')
    const long = 'http://a.b '.repeat(1800)
    const answers = []
    for (let round = 0; round < 30; round += 1) answers.push((await post(anna, `${long}${round}`)).statusCode)

    expect(answers.filter((status) => status === 201).length).toBeLessThan(28)
    expect(answers.at(-1)).toBe(429)
  })

  test('a picture goes when the last comment using it is deleted', async () => {
    const { app, person, post } = await setup()
    const anna = person('Anna')
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#a33' } })
      .png()
      .toBuffer()
    const { path } = (
      await app.inject({
        method: 'POST',
        url: '/api/images',
        headers: { ...anna.headers, 'content-type': 'image/png' },
        payload: png,
      })
    ).json<{ path: string }>()

    const first = (await post(anna, `One ![](${path})`)).json<Comment>()
    const second = (await post(anna, `Two ![](${path})`)).json<Comment>()
    const remove = (id: string) =>
      app.inject({ method: 'DELETE', url: `/api/comments/${id}`, headers: anna.headers })

    await remove(first.id)
    expect((await app.inject({ url: path })).statusCode).toBe(200)

    await remove(second.id)
    expect((await app.inject({ url: path })).statusCode).toBe(404)
  })
})

describe('addresses', () => {
  test('a site keeps plain origins whatever was typed', async () => {
    const { app, admin } = await setup()
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/admin/sites/blog',
      headers: admin.headers,
      payload: siteBody({
        origins: ['https://User@Blog.Example.org:443/path?x=1', 'http://localhost:8080/'],
      }),
    })

    expect(saved.json<Site>().origins).toEqual(['https://blog.example.org', 'http://localhost:8080'])
  })

  test('the admin pages may not be framed', async () => {
    const { app } = await setup()
    const shell = await app.inject({ url: '/admin/' })

    expect(shell.headers['x-frame-options']).toBe('DENY')
    expect(shell.headers['content-security-policy']).toContain("frame-ancestors 'none'")
  })
})

describe('ratings', () => {
  const rate = (
    app: ReturnType<typeof testApp>['app'],
    who: { headers: Record<string, string> },
    rating: number | null,
    parent_id: string | null = null,
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/sites/blog/comments',
      headers: who.headers,
      payload: {
        page_key: 'post-1',
        page_url: `${HOST}/post-1`,
        page_title: 'Post one',
        parent_id,
        markdown: 'Tried it',
        rating,
      },
    })

  test('a site that does not ask for stars keeps none', async () => {
    const { app, person, thread } = await setup()
    const made = await rate(app, person('Anna'), 4)

    expect(made.json<Comment>().rating).toBeNull()
    expect((await thread()).ratings).toBe(false)
    expect((await thread()).rating_summary).toBeNull()
  })

  test('the page average counts the latest stars of each person, and only what readers see', async () => {
    const { app, person, thread, admin } = await setup({ ratings: true })
    const anna = person('Anna')
    const bo = person('Bo')
    const cia = person('Cia')

    const first = (await rate(app, anna, 2)).json<Comment>()
    expect(first.rating).toBe(2)
    expect((await rate(app, anna, 5)).json<Comment>().rating).toBe(5)
    expect((await rate(app, bo, 4)).statusCode).toBe(201)
    expect((await rate(app, bo, 1, first.id)).json<Comment>().rating).toBeNull()
    expect((await rate(app, bo, null)).json<Comment>().rating).toBeNull()
    const hidden = (await rate(app, cia, 1)).json<Comment>()
    await app.inject({
      method: 'POST',
      url: `/api/comments/${hidden.id}/status`,
      headers: { ...admin.headers, origin: OWN },
      payload: { status: 'hidden' },
    })

    const read = await thread()
    expect(read.ratings).toBe(true)
    expect(read.rating_summary).toEqual({ count: 2, average: 4.5 })
    expect((await rate(app, cia, 6)).statusCode).toBe(400)
    expect((await rate(app, cia, 2.5)).statusCode).toBe(400)
  })

  test('an edit can change or clear the stars, and leaves them alone when it does not name them', async () => {
    const { app, person, thread } = await setup({ ratings: true })
    const anna = person('Anna')
    const made = (await rate(app, anna, 3)).json<Comment>()
    const edit = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PUT', url: `/api/comments/${made.id}`, headers: anna.headers, payload })

    expect((await edit({ markdown: 'Tried it again' })).json<Comment>().rating).toBe(3)
    expect((await edit({ markdown: 'Tried it again', rating: 5 })).json<Comment>().rating).toBe(5)
    expect((await thread()).rating_summary).toEqual({ count: 1, average: 5 })
    const cleared = (await edit({ markdown: 'Tried it again', rating: null })).json<Comment>()
    expect(cleared.rating).toBeNull()
    expect(cleared.version_count).toBe(4)
    expect((await thread()).rating_summary).toBeNull()

    const history = await app.inject({ url: `/api/comments/${made.id}/versions`, headers: { origin: HOST } })
    expect(history.json<VersionInfo[]>().map((version) => version.rating)).toEqual([3, 3, 5, null])
  })

  test('changing only the stars is an edit like any other: held again, and refused when the history is full', async () => {
    const { app, person, thread, admin, clock } = await setup({ ratings: true, moderation: 'all' })
    const anna = person('Anna')
    const made = (await rate(app, anna, 5)).json<Comment>()
    const approve = () =>
      app.inject({
        method: 'POST',
        url: `/api/comments/${made.id}/status`,
        headers: { ...admin.headers, origin: OWN },
        payload: { status: 'visible' },
      })
    const edit = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PUT', url: `/api/comments/${made.id}`, headers: anna.headers, payload })

    await approve()
    expect((await thread()).rating_summary).toEqual({ count: 1, average: 5 })

    const lowered = (await edit({ markdown: 'Tried it', rating: 1 })).json<Comment>()
    expect(lowered.status).toBe('pending')
    expect((await thread()).rating_summary).toBeNull()
    await approve()
    expect((await thread()).rating_summary).toEqual({ count: 1, average: 1 })

    for (const round of Array.from({ length: 28 }, (_, index) => index)) {
      clock.at += 3_600_000
      await edit({ markdown: `Tried it ${round}` })
    }
    clock.at += 3_600_000
    await approve()
    const full = await edit({ markdown: 'Tried it 27', rating: 4 })
    expect(full.statusCode).toBe(409)
    expect((await thread()).rating_summary).toEqual({ count: 1, average: 1 })
  })

  test('switching reviews off puts the stars away, and a site update that does not name them keeps them', async () => {
    const { app, person, thread, admin } = await setup({ ratings: true })
    await rate(app, person('Anna'), 4)
    const save = (body: Record<string, unknown>) =>
      app.inject({ method: 'PUT', url: '/api/admin/sites/blog', headers: admin.headers, payload: body })
    expect((await save(siteBody())).json<Site>().ratings).toBe(true)
    expect((await thread()).comments[0]?.rating).toBe(4)

    expect((await save(siteBody({ ratings: false }))).json<Site>().ratings).toBe(false)
    const off = await thread()
    expect(off.comments[0]?.rating).toBeNull()
    expect(off.rating_summary).toBeNull()
  })
})
