interface Status {
  id: string
  host: string
  token: string
  status: string
  language: string | null
  in_reply_to_id: string | null
  key: string | null
}

type Json = Record<string, unknown>

const answer = (status: number, body: Json, type = 'application/json'): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': type } })

const ACTIVITY = 'application/activity+json; charset=utf-8'

const readJson = (init: RequestInit | undefined): Json =>
  typeof init?.body === 'string' && init.body.startsWith('{')
    ? Object.fromEntries(Object.entries(JSON.parse(init.body)))
    : {}

const readForm = (init: RequestInit | undefined): URLSearchParams =>
  new URLSearchParams(typeof init?.body === 'string' ? init.body : '')

const headerOf = (init: RequestInit | undefined, name: string): string | null =>
  new Headers(init?.headers).get(name)

const ELSEWHERE = 'https://elsewhere.example'

const titled = (who: string): string => who.slice(0, 1).toUpperCase() + who.slice(1)

export const fakeMastodon = () => {
  const statuses: Status[] = []
  const replies = new Map<string, Json[]>()
  const gone = new Set<string>()
  const asked: string[] = []
  const origin = new Map<string, Json>()
  const held: (() => void)[] = []
  const clients = new Map<string, string>()
  const state = {
    down: false,
    apps: 0,
    forgotten: false,
    refuse: false,
    hold_posts: false,
    hold_tokens: false,
    username: '',
    origin_type: ACTIVITY,
    origin_down: false,
    refuses_documents: false,
    refuses_actors: false,
    post_uri: '',
  }

  const reply = (id: string, who: string, content: string, extra: Json = {}): Json => {
    const uri = `${ELSEWHERE}/statuses/${id}`
    const actor = `${ELSEWHERE}/users/${who}`
    origin.set(uri, {
      id: uri,
      type: 'Note',
      attributedTo: actor,
      inReplyTo: 'https://social.example/statuses/s1',
      content,
      url: `${ELSEWHERE}/@${who}/${id}`,
    })
    origin.set(actor, { id: actor, type: 'Person', preferredUsername: who, name: titled(who) })

    return {
      id,
      uri,
      url: `${ELSEWHERE}/@${who}/${id}`,
      content,
      created_at: '2026-12-22T12:30:00.000Z',
      edited_at: null,
      visibility: 'public',
      spoiler_text: '',
      account: {
        id: `r-${who}`,
        username: who,
        acct: `${who}@elsewhere.example`,
        display_name: titled(who),
        url: `${ELSEWHERE}/@${who}`,
        avatar_static: null,
      },
      ...extra,
    }
  }

  const signedIn = (init: RequestInit | undefined): string | undefined =>
    /^Bearer tok-(.+)$/.exec(headerOf(init, 'authorization') ?? '')?.[1]

  const posted = (found: Status): Json => ({
    id: found.id,
    uri: `https://${found.host}/statuses/${found.id}`,
    url: `https://${found.host}/@${found.token}/${found.id}`,
  })

  const own = (id: string): Json[] =>
    statuses
      .filter((found) => found.in_reply_to_id === id)
      .map((found) => ({
        ...posted(found),
        content: `<p>${found.status}</p>`,
        created_at: '2026-12-22T12:10:00.000Z',
        edited_at: null,
        visibility: 'public',
        spoiler_text: '',
        account: {
          id: `u-${found.token}`,
          username: found.token,
          acct: found.token,
          display_name: titled(found.token),
          url: `https://${found.host}/@${found.token}`,
          avatar_static: null,
        },
      }))

  const post = (host: string, init: RequestInit | undefined): Response => {
    const who = signedIn(init)
    if (who === undefined) return answer(401, { error: 'unauthorized' })
    if (state.refuse) return answer(422, { error: 'Validation failed' })

    const key = headerOf(init, 'idempotency-key')
    const again = statuses.find((found) => key !== null && found.key === key)
    if (again !== undefined) return answer(200, posted(again))

    const body = readJson(init)
    const made: Status = {
      id: `s${statuses.length + 1}`,
      host,
      token: who,
      status: String(body.status),
      language: typeof body.language === 'string' ? body.language : null,
      in_reply_to_id: typeof body.in_reply_to_id === 'string' ? body.in_reply_to_id : null,
      key,
    }
    statuses.push(made)

    return answer(200, state.post_uri === '' ? posted(made) : { ...posted(made), uri: state.post_uri })
  }

  const change = (id: string, init: RequestInit | undefined): Response => {
    const found = statuses.find((entry) => entry.id === id && entry.token === signedIn(init))
    if (found === undefined) return answer(404, { error: 'not found' })

    if (init?.method === 'DELETE') statuses.splice(statuses.indexOf(found), 1)
    else {
      const { status, language } = readJson(init)
      found.status = String(status)
      if (typeof language === 'string') found.language = language
    }

    return answer(200, posted(found))
  }

  const profile = (host: string, init: RequestInit | undefined): Response => {
    const who = signedIn(init)

    return who === undefined
      ? answer(401, { error: 'unauthorized' })
      : answer(200, {
          id: `u-${who}`,
          username: state.username || who,
          acct: who,
          display_name: titled(who),
          url: `https://${host}/@${who}`,
          avatar_static: null,
        })
  }

  const fixed: Record<string, (url: URL, init: RequestInit | undefined) => Response> = {
    '/.well-known/webfinger': (url) =>
      url.host === 'handles.example'
        ? new Response(null, {
            status: 301,
            headers: { location: `https://social.example${url.pathname}${url.search}` },
          })
        : answer(200, {
            links: [
              {
                rel: 'self',
                href: `https://${url.host === 'example.social' ? 'social.example' : url.host}/users/x`,
              },
            ],
          }),
    '/.well-known/oauth-authorization-server': () =>
      answer(200, { scopes_supported: ['read', 'write', 'profile'] }),
    '/api/v1/apps': (url) => {
      state.apps += 1
      state.forgotten = false
      clients.set(url.host, `client-${state.apps}`)

      return answer(200, { client_id: `client-${state.apps}`, client_secret: 'secret-1' })
    },
    '/api/v2/instance': () =>
      answer(200, { domain: 'example.social', configuration: { statuses: { max_characters: 500 } } }),
    '/oauth/token': (url, init) => {
      const form = readForm(init)
      if (state.forgotten || form.get('client_id') !== clients.get(url.host)) {
        return answer(401, { error: 'invalid_client' })
      }
      if (form.get('grant_type') === 'client_credentials') return answer(200, { access_token: 'tok-app' })

      return (form.get('code_verifier') ?? '') === '' || (form.get('redirect_uri') ?? '') === ''
        ? answer(400, { error: 'invalid_grant' })
        : answer(200, { access_token: `tok-${form.get('code')}` })
    },
    '/oauth/revoke': () => answer(200, {}),
    '/api/v1/accounts/verify_credentials': (url, init) => profile(url.host, init),
    '/api/v1/statuses': (url, init) => post(url.host, init),
  }

  const one = (id: string, init: RequestInit | undefined): Response => {
    if (init?.method !== undefined && init.method !== 'GET') return change(id, init)

    return gone.has(id) ? answer(404, { error: 'gone' }) : answer(200, { id })
  }

  const theirApi = (pathname: string): Response => {
    const [, id = '', context] = /^\/api\/v1\/statuses\/([^/]+)(\/context)?$/.exec(pathname) ?? []
    const note = origin.get(`${ELSEWHERE}/statuses/${id}`)
    if (note === undefined) return answer(404, { error: 'Record not found' })

    const who = String(note.attributedTo).split('/').at(-1) ?? ''
    const above = { id: 'above', uri: note.inReplyTo }

    return answer(
      200,
      context === undefined
        ? {
            id,
            uri: note.id,
            url: note.url,
            content: note.content,
            created_at: '2026-12-22T12:30:00.000Z',
            visibility: 'public',
            in_reply_to_id: 'above',
            account: {
              id: `e-${who}`,
              username: who,
              acct: who,
              display_name: titled(who),
              url: `${ELSEWHERE}/@${who}`,
            },
          }
        : { ancestors: [{ id: 'older', uri: `${ELSEWHERE}/statuses/older` }, above], descendants: [] },
    )
  }

  const refused = (url: URL): boolean =>
    state.refuses_documents || (state.refuses_actors && url.pathname.startsWith('/users/'))

  const theirs = (url: URL): Response => {
    const found = origin.get(url.href)
    if (state.origin_down) return answer(503, { error: 'down' })
    if (url.pathname.startsWith('/api/')) return theirApi(url.pathname)
    if (refused(url)) return answer(401, { error: 'Request not signed' })

    return found === undefined ? answer(404, { error: 'unknown' }) : answer(200, found, state.origin_type)
  }

  const route = (url: URL, init: RequestInit | undefined): Response => {
    const wanted = headerOf(init, 'accept') ?? ''
    if (url.origin === ELSEWHERE || (wanted.includes('activity+json') && origin.has(url.href))) {
      return theirs(url)
    }

    const known = fixed[url.pathname]
    if (known !== undefined) return known(url, init)

    const id = /^\/api\/v1\/statuses\/([^/]+)$/.exec(url.pathname)?.[1]
    const thread = /^\/api\/v1\/statuses\/([^/]+)\/context$/.exec(url.pathname)?.[1]
    if (id !== undefined) return one(id, init)
    if (thread === undefined) return answer(404, { error: 'unknown' })

    return gone.has(thread)
      ? answer(404, { error: 'gone' })
      : answer(200, { ancestors: [], descendants: [...own(thread), ...(replies.get(thread) ?? [])] })
  }

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input)
    asked.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`)

    if (state.down) return Promise.reject(new Error('down'))

    const answered = route(url, init)
    const waits =
      init?.method === 'POST' &&
      ((state.hold_posts && url.pathname === '/api/v1/statuses') ||
        (state.hold_tokens && url.pathname === '/oauth/token'))

    return waits
      ? new Promise((resolve) => {
          held.push(() => resolve(answered))
        })
      : Promise.resolve(answered)
  }

  const release = (): void => {
    state.hold_posts = false
    for (const go of held.splice(0)) go()
  }

  const withdraw = (id: string): void => {
    origin.delete(`${ELSEWHERE}/statuses/${id}`)
  }

  return { fetch, statuses, replies, gone, asked, state, origin, reply, release, withdraw }
}
