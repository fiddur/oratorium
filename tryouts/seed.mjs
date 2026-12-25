const base = process.argv[2] ?? 'http://localhost:3000'
const setupToken = process.argv[3] ?? process.env.SETUP_TOKEN

const call = async (path, { method = 'GET', token, body, headers = {} } = {}) => {
  const answered = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await answered.text()
  if (answered.status >= 400) throw new Error(`${method} ${path} answered ${answered.status}: ${text}`)

  return text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text
}

const signIn = async (name, setup_token) => {
  const { ticket, state } = await call('/api/auth/tickets', { method: 'POST', body: { setup_token } })
  await call(`/auth/start/dev?state=${encodeURIComponent(state)}`)
  const done = await fetch(`${base}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state, name }),
  })
  const code = /data-pass="[^".]+\.([^"]+)"/.exec(await done.text())?.[1]

  return call('/api/auth/claim', { method: 'POST', body: { ticket, code } })
}

const setup = { 'x-setup-token': setupToken }
await call('/api/admin/providers', {
  method: 'POST',
  headers: setup,
  body: { id: 'dev', kind: 'dev', label: 'Test sign-in' },
})

const admin = await signIn('Fredrik', setupToken)
const anna = await signIn('Anna Lind')
const maria = await signIn('Maria K')
const tor = await signIn('T. Nyman')

for (const site of [
  {
    id: 'byggvir',
    name: 'Byggvir',
    moderation: 'first',
    ratings: true,
    post_tags: ['recipe', 'byggvir'],
    post_language: 'sv',
    owner_ids: [],
  },
  { id: 'field-notes', name: 'Field notes', moderation: 'open', owner_ids: [anna.me.id] },
]) {
  await call('/api/admin/sites', {
    method: 'POST',
    token: admin.token,
    body: { ...site, origins: [base, 'https://recept.example.org'], notify: 'held' },
  })
}

const post = (who, site, markdown, parent_id = null, rating = null) =>
  call(`/api/sites/${site}/comments`, {
    method: 'POST',
    token: who.token,
    body: {
      page_key: 'demo',
      page_url: `${base}/demo?site=${site}`,
      page_title: 'A page with comments',
      parent_id,
      markdown,
      rating,
    },
  })

const first = await post(
  admin,
  'byggvir',
  'Made this on Sunday. **Twenty minutes** was enough in my oven.',
  null,
  4,
)
await call(`/api/comments/${first.id}`, {
  method: 'PUT',
  token: admin.token,
  body: {
    markdown: 'Made this on Sunday. **Twenty-five minutes** was enough in my oven, on the middle shelf.',
  },
})
const question = await post(anna, 'byggvir', 'Can the dough rest overnight in the fridge?')
await call(`/api/comments/${question.id}/status`, {
  method: 'POST',
  token: admin.token,
  body: { status: 'visible' },
})
await post(admin, 'byggvir', '@Anna Lind yes, up to a day. Take it out an hour before baking.', question.id)
await post(maria, 'byggvir', 'Lovely with cardamom:\n\n- 2 tsp ground\n- a pinch on top')
await post(tor, 'byggvir', 'Cheap watches at my site, click here')
const rude = await post(tor, 'field-notes', 'This whole post is rubbish.')
await post(maria, 'field-notes', 'I found it useful, thank you.', rude.id)
await call(`/api/comments/${rude.id}/status`, {
  method: 'POST',
  token: anna.token,
  body: { status: 'hidden' },
})

console.info(`Seeded ${base}: admin Fredrik, owner Anna Lind, sites byggvir and field-notes.`)
