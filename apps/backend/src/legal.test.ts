import type { Operator } from '@oratorium/shared'

import { describe, expect, test } from 'vitest'

import { testApp } from './testing/harness.ts'

const OWN = 'https://comments.example.org'

const save = (made: ReturnType<typeof testApp>, payload: Partial<Operator>, admin = true) =>
  made.app.inject({
    method: 'PUT',
    url: '/api/admin/operator',
    headers: made.person('Fredrik', { admin, origin: OWN }).headers,
    payload,
  })

const read = async (url: string, operator?: Operator, env: Record<string, string> = {}) => {
  const made = testApp({}, env)
  if (operator !== undefined) expect((await save(made, operator)).statusCode).toBe(200)

  const answered = await made.app.inject({ url })
  expect(answered.statusCode).toBe(200)
  expect(answered.headers['content-type']).toBe('text/html; charset=utf-8')

  return answered.body.replaceAll(/\s+/g, ' ')
}

describe.each(['/privacy', '/terms'])('%s', (url) => {
  test('names the operator and how to reach them', async () => {
    const body = await read(url, { name: 'Anna <Berg>', contact: 'anna@example.org' })

    expect(body).toContain('<strong>Anna &lt;Berg&gt;</strong>')
    expect(body).toContain('<a href="mailto:anna@example.org">anna@example.org</a>')
    expect(body).toContain('comments.example.org')
  })

  test('links to a web address given as contact', async () => {
    const body = await read(url, { name: '', contact: 'https://example.org/contact' })

    expect(body).toContain('<a href="https://example.org/contact">')
  })

  test('still reads well when nobody is named', async () => {
    const body = await read(url)

    expect(body).toContain('run by the person who set up this server')
    expect(body).not.toContain('undefined')
    expect(body).not.toContain('noindex')
  })

  test('runs no scripts and cannot be framed', async () => {
    const { headers } = await testApp().app.inject({ url })

    expect(headers['content-security-policy']).toContain("default-src 'none'")
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  })
})

test('the policy only promises encryption when the address is HTTPS', async () => {
  const promise = 'Connections to the server are encrypted.'

  expect(await read('/privacy')).toContain(promise)
  expect(await read('/privacy', undefined, { PUBLIC_URL: 'http://localhost:3000' })).not.toContain(promise)
})

describe('who runs the server', () => {
  test('can be changed and emptied by an admin, and shows at once', async () => {
    const made = testApp()
    await save(made, { name: ' Anna ', contact: ' anna@example.org ' })
    expect((await made.app.inject({ url: '/terms' })).body).toContain('<strong>Anna</strong>')

    const emptied = await save(made, { name: '', contact: '' })
    expect(emptied.json<Operator>()).toEqual({ name: '', contact: '' })
    expect((await made.app.inject({ url: '/terms' })).body).not.toContain('Anna')
  })

  test.each(['javascript:alert(1)', 'not an address', 'ftp://example.org'])(
    'refuses %s as contact',
    async (contact) => {
      expect((await save(testApp(), { name: 'Anna', contact })).statusCode).toBe(400)
    },
  )

  test('is not for others to change', async () => {
    expect((await save(testApp(), { name: 'Bo', contact: '' }, false)).statusCode).toBe(403)
  })
})
