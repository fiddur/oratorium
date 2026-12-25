const { chromium } = require('playwright')

const base = process.argv[2] ?? 'http://localhost:3000'
const fedi = process.argv[3] ?? 'http://localhost:3999'
const shots = process.argv[4]
const server = new URL(fedi).host

const say = (label, value) =>
  console.info(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)

const expect = (label, actual, wanted) => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label}: wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
  }
  say(`ok ${label}`, actual)
}

const call = async (path, { method = 'GET', token, body } = {}) => {
  const answered = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await answered.text()

  return {
    status: answered.status,
    data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text,
  }
}

const adminToken = async () => {
  const { ticket, state } = (await call('/api/auth/tickets', { method: 'POST', body: {} })).data
  await fetch(`${base}/auth/start/dev?state=${encodeURIComponent(state)}`)
  const done = await fetch(`${base}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state, name: 'Fredrik' }),
  })
  const code = /data-pass="[^".]+\.([^"]+)"/.exec(await done.text())?.[1]

  return (await call('/api/auth/claim', { method: 'POST', body: { ticket, code } })).data.token
}

const posted = async () => (await fetch(`${fedi}/statuses.json`)).json()

const until = async (label, check, seconds = 20) => {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) {
    const found = await check()
    if (found !== undefined && found !== false) return found
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`${label}: gave up after ${seconds} s`)
}

const throughMastodon = async (page, opener, name, connecting = false) => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), opener.click()])
  await popup.waitForSelector('input[name=server]')
  await popup.fill('input[name=server]', server)
  await popup.click('button[type=submit]')
  await popup.waitForSelector('input[name=name]')
  await popup.fill('input[name=name]', name)
  if (!connecting) {
    await Promise.all([
      popup.waitForEvent('close').catch(() => undefined),
      popup.click('button[type=submit]'),
    ])
    return undefined
  }

  await popup.click('button[type=submit]')
  await popup.waitForSelector('button[value=yes]')
  const asked = (await popup.locator('h1').innerText()).trim()
  await Promise.all([popup.waitForEvent('close').catch(() => undefined), popup.click('button[value=yes]')])

  return asked
}

const run = async () => {
  const token = await adminToken()
  const added = await call('/api/admin/providers', {
    method: 'POST',
    token,
    body: { id: 'mastodon', kind: 'mastodon', label: 'Mastodon' },
  })
  say('Mastodon sign-in added', added.status)

  const browser = await chromium.launch()
  const stamp = Date.now().toString(36)
  const anna = `anna${stamp}`
  const errors = []
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1040, height: 900 } })
    const page = await context.newPage()
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
    page.on('pageerror', (failure) => errors.push(String(failure)))
    await page.goto(`${base}/demo?site=byggvir`)
    await page.locator('.item').first().waitFor()

    return page
  }
  const snap = async (page, name) =>
    shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })

  const page = await open()
  await throughMastodon(page, page.getByRole('button', { name: 'Mastodon' }), anna)
  await page.locator('.who strong').first().waitFor()
  const handle = `${anna}@${server}`
  expect(
    'signed in with the Mastodon name',
    await page.locator('#write .who strong').textContent(),
    anna.slice(0, 1).toUpperCase() + anna.slice(1),
  )
  const share = page.locator('#write .share input')
  expect('posting from the account is offered and on', await share.isChecked(), true)
  expect(
    'the box names the account',
    (await page.locator('#write .share').textContent()).trim(),
    `Also post from @${handle}`,
  )

  await page.locator('#write textarea').fill(`Baked it **twice** ${stamp}`)
  await page.locator('#write .rate input').nth(4).check()
  await page.locator('#write .go').click()
  const written = page.locator('.item', { hasText: `Baked it twice ${stamp}` })
  await written.waitFor()
  const mine = page.locator(`[id="${await written.getAttribute('id')}"]`)
  await page.waitForTimeout(1500)
  expect(
    'a held comment is not posted yet',
    (await posted()).filter((status) => status.text.includes(stamp)).length,
    0,
  )

  const queue = (await call('/api/moderation/comments?status=pending', { token })).data.comments
  const held = queue.find((comment) => comment.excerpt.includes(stamp))
  await call(`/api/comments/${held.id}/status`, { method: 'POST', token, body: { status: 'visible' } })
  const status = await until('the post after approval', async () =>
    (await posted()).find((entry) => entry.text.includes(stamp)),
  )
  expect(
    'the post has the stars, the words, the page address and the hashtags',
    status.text,
    `★★★★★\n\nBaked it twice ${stamp}\n\n${base}/demo?site=byggvir\n\n#recipe #byggvir`,
  )
  expect('the post is in the language of the site', status.language, 'sv')
  await page.reload()
  await mine.waitFor()
  expect(
    'the comment links to the post',
    await mine
      .getByRole('link', { name: `on ${server}` })
      .first()
      .getAttribute('href'),
    status.url,
  )
  await snap(page, 'fedi-1-posted')

  await fetch(`${fedi}/reply`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      to: status.id,
      who: `erik${stamp}`,
      text: `@${anna} Looks great ${stamp} <b>really</b>`,
    }),
  })
  say('waiting for the reply to be read', 'up to four minutes')
  const waiting = await until(
    'the reply in the owner’s queue',
    async () =>
      (await call('/api/moderation/comments?status=pending', { token })).data.comments.find((comment) =>
        comment.excerpt.includes(`Looks great ${stamp}`),
      ),
    240,
  )
  expect('a first reply from elsewhere is held like anyone’s', waiting.author.name, `Erik${stamp}`)
  await call(`/api/comments/${waiting.id}/status`, { method: 'POST', token, body: { status: 'visible' } })
  await page.reload()
  const reply = page.locator('.replies .item', { hasText: `Looks great ${stamp}` })
  await reply.waitFor()
  expect(
    'the reply keeps its words as text',
    (await reply.locator('.body').textContent()).trim(),
    `Looks great ${stamp} <b>really</b>`,
  )
  expect(
    'its author links to their profile',
    await reply.locator('.meta a').first().getAttribute('href'),
    `${fedi}/@erik${stamp}`,
  )
  await snap(page, 'fedi-2-reply')

  const other = await open()
  const [popup] = await Promise.all([
    other.waitForEvent('popup'),
    other.getByRole('button', { name: 'Test sign-in' }).click(),
  ])
  await popup.waitForSelector('input[name=name]')
  await popup.fill('input[name=name]', `Bo ${stamp}`)
  await Promise.all([popup.waitForEvent('close').catch(() => undefined), popup.click('button[type=submit]')])
  await other.locator('.who strong').first().waitFor()
  expect('no box without a connected account', await other.locator('#write .share').count(), 0)
  const asked = await throughMastodon(
    other,
    other.getByRole('button', { name: 'Connect Mastodon' }),
    `bo${stamp}`,
    true,
  )
  expect('connecting asks first, naming the account', asked, `Connect @bo${stamp}@${server}?`)
  await other.getByRole('button', { name: `Disconnect @bo${stamp}@${server}` }).waitFor()
  expect(
    'still the same person after connecting',
    await other.locator('#write .who strong').textContent(),
    `Bo ${stamp}`,
  )

  const theirs = other.locator('.item', { hasText: `Baked it twice ${stamp}` }).first()
  await theirs.getByRole('button', { name: 'Reply', exact: true }).first().click()
  await theirs.locator('.composer textarea').fill(`Same here ${stamp}`)
  expect(
    'a reply to a posted comment can be posted too',
    await theirs.locator('.composer .share input').isChecked(),
    true,
  )
  await theirs.locator('.composer .go').click()
  const theirsHeld = await until('the second reply in the queue', async () =>
    (await call('/api/moderation/comments?status=pending', { token })).data.comments.find((comment) =>
      comment.excerpt.includes(`Same here ${stamp}`),
    ),
  )
  await call(`/api/comments/${theirsHeld.id}/status`, { method: 'POST', token, body: { status: 'visible' } })
  const answer = await until('the reply as a post', async () =>
    (await posted()).find((entry) => entry.text.includes(`Same here ${stamp}`)),
  )
  expect('it answers the first post', answer.in_reply_to_id, status.id)
  await snap(other, 'fedi-3-connected')

  await mine.getByRole('button', { name: 'Edit', exact: true }).first().click()
  await mine.locator('.composer textarea').fill(`Baked it three times ${stamp}`)
  await mine.locator('.composer .go').click()
  await until('the edited post', async () =>
    (await posted()).some((entry) => entry.text.includes(`three times ${stamp}`)),
  )
  say('ok an edit changes the post', true)

  await other.getByRole('button', { name: `Disconnect @bo${stamp}@${server}` }).click()
  await other.getByRole('button', { name: 'Connect Mastodon' }).waitFor()
  say('ok disconnecting brings the connect link back', true)

  expect('no errors in the browser', errors, [])
  await browser.close()
}

run().catch((failure) => {
  console.error(failure)
  process.exit(1)
})
