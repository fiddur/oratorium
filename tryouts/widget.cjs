const { chromium } = require('playwright')

const base = process.argv[2] ?? 'http://localhost:3000'
const shots = process.argv[3]
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWM42WWFFTEMLQkA68JjQVmi7DkAAAAASUVORK5CYII=',
  'base64',
)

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
  await page.locator('.who strong').first().waitFor()
}

const link = (scope, text) => scope.getByRole('button', { name: text, exact: true })

const run = async () => {
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1040, height: 900 } })
  const page = await context.newPage()
  const errors = []
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  page.on('pageerror', (failure) => errors.push(String(failure)))
  const snap = async (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
  const stamp = Date.now().toString(36)

  await page.goto(`${base}/demo?site=byggvir`)
  await page.locator('.item').first().waitFor()
  await snap('1-signed-out')

  await page.locator('#write textarea').fill('Kept through sign-in')
  await signIn(page, 'Maria K')
  expect(
    'draft survives signing in',
    await page.locator('#write textarea').inputValue(),
    'Kept through sign-in',
  )

  const area = page.locator('#write textarea')
  await area.fill(`Dark syrup ${stamp}`)
  await area.selectText()
  await page.locator('#write .tb.bold').click()
  expect('bold wraps the selection', await area.inputValue(), `**Dark syrup ${stamp}**`)

  await page.waitForTimeout(100)
  await area.press('Control+End')
  await page.locator('#write input[type=file]').setInputFiles([
    { name: 'crumb.png', mimeType: 'image/png', buffer: PNG },
    { name: 'crust.png', mimeType: 'image/png', buffer: PNG },
  ])
  await page.waitForFunction(
    () =>
      document
        .querySelector('#oratorium')
        .shadowRoot.querySelector('#write textarea')
        .value.match(/\(\/api\/images\/\w+\)/g)?.length === 2,
  )
  expect(
    'two pictures picked together both arrive',
    (await area.inputValue()).match(/\(\/api\/images\/\w+\)/g).length,
    2,
  )
  await page.locator('#write [role=tab]').nth(1).click()
  await page.locator('#write .preview img').first().waitFor()
  expect(
    'preview shows the bold text',
    await page.locator('#write .preview strong').innerText(),
    `Dark syrup ${stamp}`,
  )
  await snap('2-preview')

  await page.locator('#write .rate .star').nth(4).click()
  await page.locator('#write .go').click()
  const posted = page.locator('.item', { hasText: `Dark syrup ${stamp}` })
  await posted.waitFor()
  expect(
    'the stars show on the comment',
    await posted.locator('.meta .stars').getAttribute('aria-label'),
    '5 of 5 stars',
  )
  const mine = page.locator(`[id="${await posted.getAttribute('id')}"]`)
  const starred = () =>
    mine.locator('.composer .rate input').evaluateAll((all) => all.findIndex((one) => one.checked) + 1)
  await link(mine, 'Edit').click()
  await mine.locator('.composer .rate input').nth(1).check()
  await link(mine, 'Cancel').click()
  await link(mine, 'Edit').click()
  expect('an edit starts from the stored stars, not from ones picked and cancelled', await starred(), 5)
  await link(mine, 'Cancel').click()
  expect(
    'the page shows the average of what readers see',
    await page.locator('.head .sum').innerText(),
    '★ 4.0 of 5 · 1 rating',
  )
  expect(
    'a first comment waits for approval',
    await posted.locator('.flag').innerText(),
    'Waiting for approval. Only you can see this for now.',
  )

  await link(page.locator('.item', { hasText: 'Can the dough rest' }).first(), 'Reply')
    .first()
    .click()
  await page.locator('.item .composer textarea').fill(`Rested 12 hours ${stamp}`)
  await page.locator('.item .composer .go').click()
  const replyId = await page
    .locator('.replies .item', { hasText: `Rested 12 hours ${stamp}` })
    .getAttribute('id')
  const reply = page.locator(`[id="${replyId}"]`)

  await link(reply, 'Edit').click()
  await reply.locator('textarea').fill(`Rested 14 hours ${stamp}`)
  await reply.locator('.go').click()
  await link(reply, 'edited').click()
  await page.locator('dialog .diff').waitFor()
  expect(
    'history shows what changed',
    await page.locator('dialog .diff').innerHTML(),
    `Rested <del>12</del><ins>14</ins> hours ${stamp}`,
  )
  await snap('3-history')
  await page.locator('dialog .go').click()

  await link(page.locator('.who'), 'Sign out').click()
  await page.locator('button.idp').first().waitFor()
  await signIn(page, 'Fredrik')
  await page.locator('.note').waitFor()
  await snap('4-moderator')

  const held = page.locator('.item.held', { hasText: `Dark syrup ${stamp}` })
  await link(held, 'Approve').click()
  await page.locator('.item:not(.held)', { hasText: `Dark syrup ${stamp}` }).waitFor()
  say('ok approved on the page', 'the comment is public')

  const shown = page.locator('.item', { hasText: `Dark syrup ${stamp}` })
  await link(shown, 'Hide').click()
  await link(page.locator('.item.held', { hasText: `Dark syrup ${stamp}` }), 'Show again').waitFor()
  say('ok hidden on the page', 'the owner can show it again')

  await link(page.locator('.who'), 'Sign out').click()
  await page.locator('button.idp').first().waitFor()
  const loose = await context.newPage()
  page.once('popup', (popup) => {
    const move = () => {
      if (!popup.url().includes('/auth/')) return

      popup.off('framenavigated', move)
      const address = popup.url()
      void popup.close().then(() => loose.goto(address))
    }
    popup.on('framenavigated', move)
    move()
  })
  await page.locator('button.idp').first().click()
  await loose.waitForSelector('input[name=name]')
  await loose.fill('input[name=name]', 'Maria K')
  await loose.click('button[type=submit]')
  await page.locator('.who strong').first().waitFor()
  expect(
    'signs in when the window lost its link to the page',
    await page.locator('.who strong').first().innerText(),
    'Maria K',
  )
  expect('the code is gone from the address', loose.url().includes('oratorium-pass'), false)
  await loose.close()

  const phone = await browser.newPage({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' })
  await phone.goto(`${base}/demo?site=field-notes`)
  await phone.locator('.item').first().waitFor()
  expect(
    'no sideways scrolling on a phone',
    await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  )
  expect(
    'a hidden comment with replies leaves a marker',
    (await phone.locator('.stone').innerText()).split(' · ')[0],
    'Hidden by a moderator',
  )
  if (shots) await phone.screenshot({ path: `${shots}/5-phone-dark.png`, fullPage: true })

  expect('nothing was logged as an error', errors, [])
  await browser.close()
}

run().catch((failure) => {
  console.error(String(failure))
  process.exit(1)
})
