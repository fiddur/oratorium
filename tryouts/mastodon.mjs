import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 3999)
const base = `http://localhost:${port}`
const statuses = []

const escaped = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

const nameOf = (who) => who.slice(0, 1).toUpperCase() + who.slice(1)

const accountOf = (who) => ({
  id: `u-${who}`,
  username: who,
  acct: who,
  display_name: nameOf(who),
  url: `${base}/@${who}`,
  avatar_static: null,
})

const shown = (status) => ({
  id: status.id,
  uri: `${base}/statuses/${status.id}`,
  url: `${base}/@${status.who}/${status.id}`,
  content: `<p>${escaped(status.text).replaceAll('\n', '<br>')}</p>`,
  text: status.text,
  language: status.language,
  created_at: status.created_at,
  edited_at: status.edited_at,
  visibility: 'public',
  spoiler_text: '',
  in_reply_to_id: status.in_reply_to_id,
  account: accountOf(status.who),
})

const under = (id) =>
  statuses.filter((status) => status.in_reply_to_id === id).flatMap((status) => [status, ...under(status.id)])

const add = (who, text, in_reply_to_id, key = null, language = null) => {
  const made = {
    id: String(statuses.length + 101),
    who,
    text,
    in_reply_to_id: in_reply_to_id ?? null,
    key,
    language,
    created_at: new Date().toISOString(),
    edited_at: null,
  }
  statuses.push(made)

  return made
}

const bodyOf = (request) =>
  new Promise((resolve) => {
    const parts = []
    request.on('data', (part) => parts.push(part))
    request.on('end', () => resolve(Buffer.concat(parts).toString()))
  })

const fieldsOf = (text, type) =>
  (type ?? '').includes('json') ? JSON.parse(text || '{}') : Object.fromEntries(new URLSearchParams(text))

const send = (response, status, body, type = 'application/json') => {
  response.writeHead(status, { 'content-type': type })
  response.end(type === 'application/json' ? JSON.stringify(body) : body)
}

const page = (body) =>
  `<!doctype html><meta charset="utf-8"><title>Pretend Mastodon</title><body style="font:16px system-ui;max-width:40rem;margin:2rem auto">${body}`

const signInPage = (query) =>
  page(`<h1>Pretend Mastodon</h1><p>Oratorium asks to see your profile and post for you.</p>
<form action="/oauth/go"><input type="hidden" name="redirect_uri" value="${escaped(query.get('redirect_uri') ?? '')}">
<input type="hidden" name="state" value="${escaped(query.get('state') ?? '')}">
<label>Your user name <input name="name" required pattern="[a-z0-9]+" autofocus></label>
<button type="submit">Authorize</button></form>`)

const timeline = () =>
  page(
    `<h1>Pretend Mastodon</h1>${statuses
      .map(
        (status) => `<article id="s${status.id}"><p><b>@${status.who}</b>${
          status.in_reply_to_id === null ? '' : ` in reply to ${status.in_reply_to_id}`
        }</p><pre style="white-space:pre-wrap">${escaped(status.text)}</pre>
<form method="post" action="/reply"><input type="hidden" name="to" value="${status.id}">
<input name="who" value="erik" size="8"> <input name="text" placeholder="Reply" size="30"> <button>Reply</button></form></article><hr>`,
      )
      .join('')}`,
  )

const tokenOf = (request) => /^Bearer tok-(.+)$/.exec(request.headers.authorization ?? '')?.[1]

const one = (request, response, id, fields) => {
  const found = statuses.find((status) => status.id === id)
  if (found === undefined) return send(response, 404, { error: 'Record not found' })
  if (request.method === 'GET') return send(response, 200, shown(found))
  if (found.who !== tokenOf(request)) return send(response, 403, { error: 'Not yours' })

  if (request.method === 'DELETE') statuses.splice(statuses.indexOf(found), 1)
  else Object.assign(found, { text: String(fields.status), edited_at: new Date().toISOString() })

  return send(response, 200, shown(found))
}

const post = (request, response, fields) => {
  const who = tokenOf(request)
  if (who === undefined) return send(response, 401, { error: 'The access token is invalid' })

  const key = request.headers['idempotency-key'] ?? null
  const again = statuses.find((status) => key !== null && status.key === key)

  return send(
    response,
    200,
    shown(again ?? add(who, String(fields.status), fields.in_reply_to_id, key, fields.language ?? null)),
  )
}

const fixed = {
  '/': (request, response) => send(response, 200, timeline(), 'text/html'),
  '/statuses.json': (request, response) => send(response, 200, statuses.map(shown)),
  '/.well-known/oauth-authorization-server': (request, response) =>
    send(response, 200, { scopes_supported: ['read', 'write', 'profile'] }),
  '/api/v1/apps': (request, response) =>
    send(response, 200, { client_id: 'tryout', client_secret: 'tryout' }),
  '/api/v2/instance': (request, response) =>
    send(response, 200, {
      domain: `localhost:${port}`,
      configuration: { statuses: { max_characters: 500 } },
    }),
  '/oauth/authorize': (request, response, fields, query) =>
    send(response, 200, signInPage(query), 'text/html'),
  '/oauth/go': (request, response, fields, query) => {
    const target = new URL(query.get('redirect_uri'))
    target.searchParams.set('code', query.get('name'))
    target.searchParams.set('state', query.get('state'))
    response.writeHead(302, { location: target.toString() })
    response.end()
  },
  '/oauth/token': (request, response, fields) =>
    send(response, 200, {
      access_token: fields.grant_type === 'client_credentials' ? 'tok-app' : `tok-${fields.code}`,
    }),
  '/oauth/revoke': (request, response) => send(response, 200, {}),
  '/api/v1/accounts/verify_credentials': (request, response) => {
    const who = tokenOf(request)

    return who === undefined
      ? send(response, 401, { error: 'The access token is invalid' })
      : send(response, 200, accountOf(who))
  },
  '/api/v1/statuses': post,
  '/reply': (request, response, fields) => {
    add(String(fields.who), String(fields.text), String(fields.to))
    response.writeHead(303, { location: '/' })
    response.end()
  },
}

createServer(async (request, response) => {
  const url = new URL(request.url, base)
  const fields = fieldsOf(await bodyOf(request), request.headers['content-type'])
  const known = fixed[url.pathname]
  const id = /^\/api\/v1\/statuses\/([^/]+)$/.exec(url.pathname)?.[1]
  const thread = /^\/api\/v1\/statuses\/([^/]+)\/context$/.exec(url.pathname)?.[1]

  if (known !== undefined) return known(request, response, fields, url.searchParams)
  if (id !== undefined) return one(request, response, id, fields)
  if (thread === undefined) return send(response, 404, { error: 'Not found' })

  return statuses.some((status) => status.id === thread)
    ? send(response, 200, { ancestors: [], descendants: under(thread).map(shown) })
    : send(response, 404, { error: 'Record not found' })
}).listen(port, () => {
  console.info(`Pretend Mastodon on ${base}. Start Oratorium with DEV_LOGIN=1 DEV_FEDIVERSE=${base}`)
  console.info(`and type localhost:${port} as the server when signing in. ${base}/ lists what was posted.`)
})
