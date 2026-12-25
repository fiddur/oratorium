interface Status {
  id: string
  host: string
  token: string
  status: string
  in_reply_to_id: string | null
  key: string | null
}

type Json = Record<string, unknown>

const answer = (status: number, body: Json): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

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
  const state = { down: false, apps: 0 }

  const reply = (id: string, who: string, content: string, extra: Json = {}): Json => {
    const uri = `${ELSEWHERE}/statuses/${id}`
    const actor = `${ELSEWHERE}/users/${who}`
    origin.set(uri, {
      id: uri,
      type: 'Note',
      attributedTo: actor,
      inReplyTo: 'https://social.example/statuses/s1',
      content,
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

  const post = (host: string, init: RequestInit | undefined): Response => {
    const who = signedIn(init)
    if (who === undefined) return answer(401, { error: 'unauthorized' })

    const key = headerOf(init, 'idempotency-key')
    const again = statuses.find((found) => key !== null && found.key === key)
    if (again !== undefined) return answer(200, posted(again))

    const body = readJson(init)
    const made: Status = {
      id: `s${statuses.length + 1}`,
      host,
      token: who,
      status: String(body.status),
      in_reply_to_id: typeof body.in_reply_to_id === 'string' ? body.in_reply_to_id : null,
      key,
    }
    statuses.push(made)

    return answer(200, posted(made))
  }

  const change = (id: string, init: RequestInit | undefined): Response => {
    const found = statuses.find((entry) => entry.id === id && entry.token === signedIn(init))
    if (found === undefined) return answer(404, { error: 'not found' })

    if (init?.method === 'DELETE') statuses.splice(statuses.indexOf(found), 1)
    else found.status = String(readJson(init).status)

    return answer(200, posted(found))
  }

  const profile = (host: string, init: RequestInit | undefined): Response => {
    const who = signedIn(init)

    return who === undefined
      ? answer(401, { error: 'unauthorized' })
      : answer(200, {
          id: `u-${who}`,
          username: who,
          acct: who,
          display_name: titled(who),
          url: `https://${host}/@${who}`,
          avatar_static: null,
        })
  }

  const fixed: Record<string, (url: URL, init: RequestInit | undefined) => Response> = {
    '/.well-known/webfinger': () =>
      answer(200, { links: [{ rel: 'self', href: 'https://social.example/users/x' }] }),
    '/.well-known/oauth-authorization-server': () =>
      answer(200, { scopes_supported: ['read', 'write', 'profile'] }),
    '/api/v1/apps': () => {
      state.apps += 1

      return answer(200, { client_id: 'client-1', client_secret: 'secret-1' })
    },
    '/api/v2/instance': () =>
      answer(200, { domain: 'example.social', configuration: { statuses: { max_characters: 500 } } }),
    '/oauth/token': (_url, init) => answer(200, { access_token: `tok-${readForm(init).get('code')}` }),
    '/oauth/revoke': () => answer(200, {}),
    '/api/v1/accounts/verify_credentials': (url, init) => profile(url.host, init),
    '/api/v1/statuses': (url, init) => post(url.host, init),
  }

  const one = (id: string, init: RequestInit | undefined): Response => {
    if (init?.method !== undefined && init.method !== 'GET') return change(id, init)

    return gone.has(id) ? answer(404, { error: 'gone' }) : answer(200, { id })
  }

  const route = (url: URL, init: RequestInit | undefined): Response => {
    if (url.origin === ELSEWHERE) {
      const found = origin.get(url.href)

      return found === undefined ? answer(404, { error: 'unknown' }) : answer(200, found)
    }

    const known = fixed[url.pathname]
    if (known !== undefined) return known(url, init)

    const id = /^\/api\/v1\/statuses\/([^/]+)$/.exec(url.pathname)?.[1]
    const thread = /^\/api\/v1\/statuses\/([^/]+)\/context$/.exec(url.pathname)?.[1]
    if (id !== undefined) return one(id, init)
    if (thread === undefined) return answer(404, { error: 'unknown' })

    return gone.has(thread)
      ? answer(404, { error: 'gone' })
      : answer(200, { ancestors: [], descendants: replies.get(thread) ?? [] })
  }

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input)
    asked.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`)

    return state.down ? Promise.reject(new Error('down')) : Promise.resolve(route(url, init))
  }

  return { fetch, statuses, replies, gone, asked, state, origin, reply }
}
