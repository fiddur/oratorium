const { chromium } = require('playwright')

const base = process.argv[2] ?? 'http://localhost:3000'
const shots = process.argv[3]

const expect = (label, actual, wanted) => {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${label}: wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
  }
  console.info(`ok ${label}: ${JSON.stringify(actual)}`)
}

const signIn = async (page, name) => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('button.idp').first().click()])
  await popup.waitForSelector('input[name=name]')
  await popup.fill('input[name=name]', name)
  await Promise.all([popup.waitForEvent('close').catch(() => undefined), popup.click('button[type=submit]')])
}

const run = async () => {
  const { smtpServer } = await import('../apps/backend/src/testing/smtp.ts')
  const smtp = await smtpServer({ password: 's3cret' })
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1040, height: 900 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (failure) => errors.push(String(failure)))
  const snap = async (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })

  await page.goto(`${base}/admin/settings`)
  await signIn(page, 'Fredrik')
  const form = page.locator('form[aria-labelledby=mail]')
  const button = (name) => form.getByRole('button', { name, exact: true })
  await form.waitFor()
  expect('no mail server at first', await page.locator('#m-host').inputValue(), '')
  expect('no test without a mail server', await button('Send a test').isDisabled(), true)
  await snap('mail-1-empty')

  await page.selectOption('#m-security', 'tls')
  expect('the port follows the encryption', await page.locator('#m-port').inputValue(), '465')
  await page.selectOption('#m-security', 'none')
  await page.fill('#m-host', '127.0.0.1')
  await page.fill('#m-port', String(smtp.port))
  await page.fill('#m-user', 'mailer')
  await button('Save').click()
  await form.getByRole('alert').waitFor()
  await snap('mail-2-no-password')

  await page.fill('#m-password', 'wrong')
  await button('Save').click()
  await form.getByText('Saved.').waitFor()
  expect('the password field is emptied', await page.locator('#m-password').inputValue(), '')
  await button('Send a test').click()
  await form.getByText('535 wrong password').waitFor()
  await snap('mail-3-refused')

  await page.fill('#m-password', 's3cret')
  await page.fill('#m-from-address', 'notes@example.org')
  expect('no test before saving', await button('Send a test').isDisabled(), true)
  await button('Save').click()
  await form.getByText('Saved.').waitFor()
  await button('Send a test').click()
  await form.getByText('accepted a test').waitFor()
  expect('the test arrived', smtp.seen.messages.length, 1)
  expect('from the chosen sender', smtp.seen.from.at(-1)?.includes('<notes@example.org>'), true)
  await snap('mail-4-sent')

  await page.reload()
  await form.waitFor()
  expect('settings are kept', await page.locator('#m-user').inputValue(), 'mailer')
  expect('the password is not', await page.locator('#m-password').inputValue(), '')

  await page.evaluate(async () => {
    const headers = {
      authorization: `Bearer ${localStorage.getItem('oratorium-admin-token')}`,
      'content-type': 'application/json',
    }
    const { me } = await (await fetch('/api/admin/me', { headers })).json()
    const site = (await (await fetch('/api/admin/sites', { headers })).json()).find(
      (entry) => entry.id === 'byggvir',
    )
    await fetch('/api/admin/sites/byggvir', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...site, owner_ids: [me.id], notify: 'all' }),
    })
  })
  const reader = await (await browser.newContext()).newPage()
  await reader.goto(`${base}/demo?site=byggvir`)
  await signIn(reader, 'New Reader')
  await reader.locator('textarea').first().fill('Is rye flour fine too?')
  await reader
    .getByRole('button', { name: /^(Post|Publish|Send|Comment)/ })
    .first()
    .click()
  for (let tries = 0; tries < 50 && smtp.seen.messages.length < 2; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  expect('a comment reaches its owner', smtp.seen.messages.at(-1)?.includes('Is rye flour fine too?'), true)

  await page.fill('#m-host', '')
  await button('Save').click()
  await form.getByText('No email is sent').waitFor()
  await page.setViewportSize({ width: 390, height: 800 })
  await snap('mail-5-narrow')

  expect('no errors on the page', errors, [])
  await browser.close()
  await smtp.close()
}

run().catch((failure) => {
  console.error(failure)
  process.exit(1)
})
