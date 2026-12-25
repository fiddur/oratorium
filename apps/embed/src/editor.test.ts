import { describe, expect, test } from 'vitest'

import { insert, link, prefixLines, wrap } from './editor.ts'
import { stringsFor } from './strings.ts'
import { fullTime, localeOf, relativeTime } from './time.ts'

describe('editor', () => {
  test('wraps the selection and keeps it selected', () => {
    expect(wrap('make it bold now', 8, 12, '**', 'bold')).toEqual({
      text: 'make it **bold** now',
      start: 10,
      end: 14,
    })
  })

  test('puts a filler in when nothing is selected', () => {
    expect(wrap('', 0, 0, '*', 'italic')).toEqual({ text: '*italic*', start: 1, end: 7 })
  })

  test('makes a link and selects the address to type over', () => {
    const made = link('see this', 4, 8)

    expect(made.text).toBe('see [this](https://)')
    expect(made.text.slice(made.start, made.end)).toBe('https://')
  })

  test('prefixes every selected line', () => {
    expect(prefixLines('one\ntwo\nthree', 1, 6, '- ').text).toBe('- one\n- two\nthree')
  })

  test('puts a picture on a line of its own', () => {
    expect(insert('text', 4, '![](/api/images/a)').text).toBe('text\n![](/api/images/a)\n')
    expect(insert('', 0, '![](/api/images/a)').text).toBe('![](/api/images/a)\n')
  })
})

describe('wording', () => {
  test('follows the language of the page', () => {
    expect(stringsFor('sv-SE').comments(2)).toBe('2 kommentarer')
    expect(stringsFor('en').comments(1)).toBe('1 comment')
    expect(stringsFor('de').reply).toBe('Reply')
  })

  test('says how long ago in words, then as a date', () => {
    const now = Date.parse('2026-12-25T12:00:00Z')

    expect(relativeTime('2026-12-25T11:59:40Z', 'en', now)).toBe('this minute')
    expect(relativeTime('2026-12-25T09:00:00Z', 'en', now)).toBe('3 hours ago')
    expect(relativeTime('2026-12-24T10:00:00Z', 'en', now)).toBe('yesterday')
    expect(relativeTime('2026-10-01T10:00:00Z', 'en', now)).toMatch(/Oct 1, 2026/)
  })
})

describe('language of the page', () => {
  test('a tag the browser does not accept falls back instead of breaking the list', () => {
    expect(localeOf('sv')).toBe('sv')
    expect(localeOf('sv_SE')).toBe('sv-SE')
    expect(localeOf(' sv ')).toBe('sv')
    expect(localeOf('en-')).toBe('en')
    expect(localeOf('x')).toBe('en')
    expect(localeOf('')).toBe('en')
    expect(() => relativeTime('2026-12-01T10:00:00Z', localeOf('en_US'))).not.toThrow()
    expect(() => fullTime('2026-12-01T10:00:00Z', localeOf('not a language'))).not.toThrow()
  })
})
