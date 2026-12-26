import { describe, expect, test } from 'vitest'

import { testApp } from './testing/harness.ts'

const read = async (url: string, env: Record<string, string> = {}) => {
  const answered = await testApp({}, env).app.inject({ url })
  expect(answered.statusCode).toBe(200)
  expect(answered.headers['content-type']).toBe('text/html; charset=utf-8')

  return answered.body.replaceAll(/\s+/g, ' ')
}

describe.each(['/privacy', '/terms'])('%s', (url) => {
  test('names the operator and how to reach them', async () => {
    const body = await read(url, { OPERATOR_NAME: 'Anna <Berg>', OPERATOR_CONTACT: 'anna@example.org' })

    expect(body).toContain('<strong>Anna &lt;Berg&gt;</strong>')
    expect(body).toContain('<a href="mailto:anna@example.org">anna@example.org</a>')
    expect(body).toContain('comments.example.org')
  })

  test('links to a web address given as contact', async () => {
    const body = await read(url, { OPERATOR_CONTACT: 'https://example.org/contact' })

    expect(body).toContain('<a href="https://example.org/contact">')
  })

  test('still reads well when nobody is named', async () => {
    const body = await read(url)

    expect(body).toContain('run by the person who set up this server')
    expect(body).not.toContain('undefined')
    expect(body).not.toContain('noindex')
  })
})
