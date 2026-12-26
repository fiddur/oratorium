const { chromium } = require('playwright')
const { createECDH, randomBytes } = require('node:crypto')

const base = process.argv[2] ?? 'http://localhost:3000'
const shots = process.argv[3]
const pair = createECDH('prime256v1')
const PRETEND = {
  endpoint: 'https://example.com/push/tryout',
  keys: { p256dh: pair.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') },
}

const say = (label, value) =>
  console.info(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)

const expect = (label, actual, wanted) => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label}: wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
  }
  say(`ok ${label}`, actual)
}

const signIn = async (page, name) => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('button.idp').first().click()])
  await popup.waitForSelector('input[name=name]')
  await popup.fill('input[name=name]', name)
  await Promise.all([popup.waitForEvent('close').catch(() => undefined), popup.click('button[type=submit]')])
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true })

const run = async () => {
  const browser = await chromium.launch({ channel: 'chromium' })
  const context = await browser.newContext({ viewport: { width: 1040, height: 900 } })
  await context.grantPermissions(['notifications'], { origin: base })
  await context.addInitScript((pretend) => {
    if (!('PushManager' in window)) return

    PushManager.prototype.subscribe = () => Promise.resolve({ toJSON: () => pretend })
  }, PRETEND)
  const page = await context.newPage()
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) {
      errors.push(message.text())
    }
  })
  page.on('pageerror', (failure) => errors.push(String(failure)))
  const snap = async (where, name) =>
    shots && where.screenshot({ path: `${shots}/${name}.png`, fullPage: true })

  await page.goto(`${base}/demo?site=field-notes`)
  await page.locator('.item').first().waitFor()
  expect('nothing to follow before signing in', await page.locator('.follow').count(), 0)
  await signIn(page, 'Reader')
  await button(page, 'Follow this page').waitFor()
  await snap(page, 'push-1-follow')

  await button(page, 'Follow this page').click()
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    button(page, 'Turn on notifications on this device').click(),
  ])
  await popup.locator('#allow').waitFor()
  await snap(popup, 'push-2-ask')
  await Promise.all([popup.waitForEvent('close'), popup.locator('#allow').click()])
  await button(page, 'Turn off notifications on this device').waitFor()
  expect(
    'the page is followed',
    await page.locator('.follow [role=status]').innerText(),
    'You follow this page.',
  )
  await snap(page, 'push-3-following')

  const home = await context.newPage()
  home.on('pageerror', (failure) => errors.push(String(failure)))
  const cdp = await context.newCDPSession(home)
  const registered = new Promise((resolve) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0] !== undefined) resolve(registrations[0].registrationId)
    })
  })
  await home.goto(`${base}/admin/notifications`)
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: base,
    registrationId: await registered,
    data: JSON.stringify({ title: 'Bo replied', body: 'Hi', url: `${base}/demo#x`, tag: 't' }),
  })
  const shown = await home.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.getRegistration('/')
    const [first] = (await registration?.getNotifications()) ?? []

    return first && { title: first.title, body: first.body, url: first.data.url }
  })
  expect('a push is shown', await shown.jsonValue(), {
    title: 'Bo replied',
    body: 'Hi',
    url: `${base}/demo#x`,
  })

  await signIn(home, 'Reader')
  await home.getByText('Field notes ·').waitFor()
  await button(home, 'Turn on for this device').click()
  await home.locator('#allow').click()
  await home.getByRole('heading', { name: 'Notifications are on' }).waitFor()
  await home.getByRole('link', { name: 'Choose what you are told about' }).click()
  await home.getByText('All sites ·').waitFor()
  await home.getByLabel('Replies in threads you started or wrote in').uncheck()
  await home.getByText('Saved.').waitFor()
  await snap(home, 'push-4-choose')
  await button(home, 'Stop following').click()
  await home.getByText('You no longer follow').waitFor()

  await button(page, 'Turn off notifications on this device').click()
  await button(page, 'Follow this page').waitFor()
  say('ok turned off', 'by the comments, after it was unfollowed on the other page')

  const phone = await browser.newContext({
    viewport: { width: 390, height: 800 },
    colorScheme: 'dark',
    storageState: await context.storageState(),
  })
  const small = await phone.newPage()
  await small.goto(`${base}/admin/notifications`)
  await small.getByText('All sites ·').waitFor()
  await snap(small, 'push-5-phone')
  expect(
    'no sideways scrolling on a phone',
    await small.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  )

  const app = await browser.newContext({ viewport: { width: 390, height: 800 } })
  await app.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (query) =>
      query === '(display-mode: standalone)' ? { ...real('all'), matches: true } : real(query)
    window.open = () => {
      throw new Error('an installed app has no second window')
    }
  })
  const alone = await app.newPage()
  alone.on('pageerror', (failure) => errors.push(String(failure)))
  await alone.goto(`${base}/admin/notifications`)
  await alone.evaluate(() =>
    localStorage.setItem('oratorium-admin-away', 'no-such-ticket-was-ever-given kept'),
  )
  await alone.goto(`${base}/admin/notifications#oratorium-pass=kept.no-such-code-was-ever-given`)
  await alone.reload()
  await alone.getByText('The sign-in took too long').waitFor()
  await alone.locator('button.idp').first().click()
  await alone.fill('input[name=name]', 'Reader')
  await alone.click('button[type=submit]')
  await alone.getByText('Signed in as Reader').waitFor()
  expect('an installed app signs in in its own window', alone.url(), `${base}/admin/notifications`)

  expect('nothing was logged as an error', errors, [])
  await browser.close()
}

run().catch((failure) => {
  console.error(String(failure))
  process.exit(1)
})
