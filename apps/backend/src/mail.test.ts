import type { MailSettings, MailTest } from '@oratorium/shared'

import { describe, expect, test } from 'vitest'

import type { Deps } from './deps.ts'

import { sendMail, transportOf } from './mail.ts'
import { importMail } from './services/mail-import.ts'
import { mailServerOf } from './services/settings.ts'
import { testApp } from './testing/harness.ts'
import { smtpServer } from './testing/smtp.ts'

const OWN = 'https://comments.example.org'

const FILLED = {
  host: 'smtp.example.org',
  port: 465,
  security: 'tls',
  user: 'mailer',
  password: 's3cret',
  from_name: 'Field notes',
  from_address: 'notes@example.org',
}

const setup = (overrides: Partial<Deps> = {}) => {
  const made = testApp(overrides)
  const { headers } = made.person('Fredrik', { admin: true, origin: OWN })
  const save = (payload: Record<string, unknown>, by = headers) =>
    made.app.inject({ method: 'PUT', url: '/api/admin/mail', headers: by, payload })
  const read = async () => (await made.app.inject({ url: '/api/admin/mail', headers })).json<MailSettings>()
  const sendTest = (by: Record<string, string> = headers) =>
    made.app.inject({ method: 'POST', url: '/api/admin/mail/test', headers: by })

  return { ...made, headers, save, read, sendTest }
}

describe('mail settings', () => {
  test('start out empty, with the usual sender', async () => {
    const { deps, read } = setup()

    expect(await read()).toEqual({
      host: '',
      port: 587,
      security: 'starttls',
      check_certificate: true,
      user: '',
      has_password: false,
      from_name: '',
      from_address: '',
      usual_from: { name: 'Oratorium', address: 'no-reply@comments.example.org' },
    })
    expect(mailServerOf(deps)).toBeUndefined()
  })

  test('are saved, and never give the password back', async () => {
    const { deps, save, read } = setup()
    const saved = await save(FILLED)

    expect(saved.statusCode).toBe(200)
    expect(saved.body).not.toContain('s3cret')
    expect(await read()).toMatchObject({ host: 'smtp.example.org', user: 'mailer', has_password: true })
    expect(mailServerOf(deps)).toEqual({
      host: 'smtp.example.org',
      port: 465,
      security: 'tls',
      check_certificate: true,
      user: 'mailer',
      password: 's3cret',
      from: { name: 'Field notes', address: 'notes@example.org' },
    })
  })

  test('keep the password when none is given, but not for another mail server', async () => {
    const { deps, save } = setup()
    const { password, ...rest } = FILLED
    await save({ ...rest, password })

    expect((await save({ ...rest, port: 587, security: 'starttls' })).statusCode).toBe(200)
    expect(mailServerOf(deps)).toMatchObject({ port: 587, password: 's3cret' })

    const moved = await save({ ...rest, host: 'smtp.elsewhere.example' })
    expect(moved.statusCode).toBe(400)
    expect(moved.json()).toEqual({ error: 'password' })
    expect(mailServerOf(deps)).toMatchObject({ host: 'smtp.example.org' })
  })

  test('forget the password with the user name, and with the mail server', async () => {
    const { deps, save, read } = setup()
    const { password, ...rest } = FILLED
    await save({ ...rest, password })
    await save({ ...rest, user: '' })
    expect((await read()).has_password).toBe(false)

    await save({ ...rest, password })
    await save({ ...rest, host: '' })
    expect(await read()).toMatchObject({ host: '', user: '', has_password: false })
    expect(mailServerOf(deps)).toBeUndefined()
  })

  test('want a user name with a password', async () => {
    const answer = await setup().save({ ...FILLED, user: '' })

    expect(answer.statusCode).toBe(400)
    expect(answer.json()).toEqual({ error: 'user' })
  })

  test.each([
    { host: 'smtp://example.org' },
    { host: 'smtp.example.org:25' },
    { port: 0 },
    { security: 'ssl' },
    { from_address: 'no address' },
    { from_address: 'a@example.org, b@example.org' },
  ])('refuse %o', async (wrong) => {
    expect((await setup().save({ ...FILLED, ...wrong })).statusCode).toBe(400)
  })

  test('are not for others to see, change or try', async () => {
    const { app, person, save, sendTest } = setup()
    const { headers } = person('Bo', { origin: OWN })

    expect((await app.inject({ url: '/api/admin/mail', headers })).statusCode).toBe(403)
    expect((await save(FILLED, headers)).statusCode).toBe(403)
    expect((await sendTest(headers)).statusCode).toBe(403)
  })
})

describe('sending', () => {
  test('a test goes to the admin through the saved mail server', async () => {
    const smtp = await smtpServer({ password: 's3cret' })
    const { save, sendTest } = setup({ send_mail: sendMail })
    await save({ ...FILLED, host: '127.0.0.1', port: smtp.port, security: 'none' })

    const answer = (await sendTest()).json<MailTest>()
    await smtp.close()

    expect(answer).toEqual({ sent_to: 'fredrik@example.org', problem: null })
    expect(smtp.seen.auth).toEqual(['mailer:s3cret'])
    expect(smtp.seen.from[0]).toContain('<notes@example.org>')
    expect(smtp.seen.to[0]).toContain('<fredrik@example.org>')
    expect(smtp.seen.messages[0]).toContain('From: Field notes <notes@example.org>')
  })

  test('a test says what the mail server answered when it fails', async () => {
    const smtp = await smtpServer({ password: 'another' })
    const { save, sendTest } = setup({ send_mail: sendMail })
    await save({ ...FILLED, host: '127.0.0.1', port: smtp.port, security: 'none' })

    const answer = (await sendTest()).json<MailTest>()
    await smtp.close()

    expect(answer.sent_to).toBeNull()
    expect(answer.problem).toContain('535 wrong password')
  })

  test('nothing is sent unencrypted when STARTTLS is asked for', async () => {
    const smtp = await smtpServer({ password: 's3cret' })
    const { save, sendTest } = setup({ send_mail: sendMail })
    await save({ ...FILLED, host: '127.0.0.1', port: smtp.port, security: 'starttls' })

    const answer = (await sendTest()).json<MailTest>()
    await smtp.close()

    expect(answer.problem).not.toBeNull()
    expect(smtp.seen.auth).toEqual([])
    expect(smtp.seen.messages).toEqual([])
  })

  test('a test needs a mail server', async () => {
    const answer = await setup().sendTest()

    expect(answer.statusCode).toBe(409)
    expect(answer.json()).toEqual({ error: 'mail_off' })
  })
})

describe('what was set in the environment', () => {
  const started = (env: Record<string, string>) => {
    const made = setup()
    const told: string[] = []
    const warned: string[] = []
    const start = () =>
      importMail(
        { db: made.deps.db, tell: (message) => told.push(message), warn: (message) => warned.push(message) },
        env,
      )
    start()

    return { ...made, start, told, warned }
  }

  test('is copied once, and the settings win from then on', async () => {
    const { deps, start, save, told, warned } = started({
      SMTP_URL: 'smtps://mailer%40example.org:p%40ss%2Fword@smtp.example.org',
      MAIL_FROM: 'Comments <comments@example.org>',
    })

    expect(mailServerOf(deps)).toEqual({
      host: 'smtp.example.org',
      port: 465,
      security: 'tls',
      check_certificate: true,
      user: 'mailer@example.org',
      password: 'p@ss/word',
      from: { name: 'Comments', address: 'comments@example.org' },
    })
    expect(told).toHaveLength(1)
    expect(told.join()).not.toContain('p@ss')
    expect(warned).toEqual([])

    await save({ ...FILLED, host: '' })
    start()
    expect(mailServerOf(deps)).toBeUndefined()
    expect(told).toHaveLength(1)
  })

  test.each([
    ['smtp://mail.example.org', { port: 587, security: 'auto' }],
    ['smtp://mail.example.org:25?ignoreTLS=true', { port: 25, security: 'none' }],
    ['smtp://mail.example.org?requireTLS=true', { port: 587, security: 'starttls' }],
    ['smtp://mail.example.org?requireTLS=1', { port: 587, security: 'starttls' }],
    ['smtp://mail.example.org?ignoreTLS=1', { port: 587, security: 'none' }],
    ['smtps://mail.example.org:4465', { port: 4465, security: 'tls' }],
    [
      'smtps://mail.example.org?tls.rejectUnauthorized=false',
      { port: 465, security: 'tls', check_certificate: false },
    ],
    ['smtps://any?service=gmail', { host: 'smtp.gmail.com', port: 465, security: 'tls' }],
  ])('%s keeps its meaning', (SMTP_URL, wanted) => {
    expect(mailServerOf(started({ SMTP_URL }).deps)).toEqual({
      host: 'mail.example.org',
      check_certificate: true,
      user: '',
      password: '',
      from: { name: 'Oratorium', address: 'no-reply@comments.example.org' },
      ...wanted,
    })
  })

  test('says which options were left behind', () => {
    const { told, warned } = started({
      SMTP_URL: 'smtps://mail.example.org?tls.servername=other&name=here',
    })

    expect(warned.join()).toContain('name, tls.servername')
    expect(told.join()).not.toContain('can be removed')
  })

  test('falls back to the usual sender when the old one cannot be read', () => {
    const { deps, warned } = started({ SMTP_URL: 'smtps://mail.example.org', MAIL_FROM: 'Comments' })

    expect(mailServerOf(deps)?.from.address).toBe('no-reply@comments.example.org')
    expect(warned).toHaveLength(1)
  })

  test('keeps the address of a sender with a very long name', () => {
    const { deps } = started({
      SMTP_URL: 'smtps://mail.example.org',
      MAIL_FROM: `${'Comments '.repeat(20)}<comments@example.org>`,
    })

    expect(mailServerOf(deps)?.from.address).toBe('comments@example.org')
  })

  test.each(['mail.example.org', 'smtp://?service=nowhere', 'http://mail.example.org'])(
    'leaves email off and warns for %s',
    (SMTP_URL) => {
      const { deps, told, warned } = started({ SMTP_URL })

      expect(mailServerOf(deps)).toBeUndefined()
      expect(told).toEqual([])
      expect(warned).toHaveLength(1)
    },
  )

  test('is nothing when nothing was set', () => {
    const { deps, told, warned } = started({})

    expect(mailServerOf(deps)).toBeUndefined()
    expect([...told, ...warned]).toEqual([])
  })
})

test('STARTTLS is either required, taken when offered, or ignored', () => {
  const server = {
    host: 'a',
    port: 1,
    check_certificate: true,
    user: '',
    password: '',
    from: { name: '', address: '' },
  }

  expect(transportOf({ ...server, security: 'starttls' })).toMatchObject({ requireTLS: true, secure: false })
  expect(transportOf({ ...server, security: 'auto' })).toMatchObject({ requireTLS: false, ignoreTLS: false })
  expect(transportOf({ ...server, security: 'none' })).toMatchObject({ ignoreTLS: true, secure: false })
  expect(transportOf({ ...server, security: 'tls' })).toMatchObject({ secure: true })
})

test('the certificate is checked unless the settings say otherwise', async () => {
  const { deps, save, read } = setup()
  const transport = () => {
    const server = mailServerOf(deps)

    return server === undefined ? undefined : transportOf(server)
  }

  await save(FILLED)
  expect(transport()).toMatchObject({ host: 'smtp.example.org' })
  expect(transport()).not.toHaveProperty('tls')

  await save({ ...FILLED, check_certificate: false })
  expect((await read()).check_certificate).toBe(false)
  expect(transport()).toHaveProperty('tls', { rejectUnauthorized: false })
})

test('only a test is in a hurry', async () => {
  const hurries: unknown[] = []
  const { save, sendTest } = setup({
    send_mail: (_server, _mail, options) => {
      hurries.push(options?.hurry)

      return Promise.resolve()
    },
  })
  await save(FILLED)
  await sendTest()

  expect(hurries).toEqual([true])
  expect(
    transportOf({ ...FILLED, security: 'tls', check_certificate: true, from: { name: '', address: '' } }),
  ).not.toHaveProperty('greetingTimeout')
})
