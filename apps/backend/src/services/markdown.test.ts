import { describe, expect, test } from 'vitest'

import { diffWords } from './diff.ts'
import { absoluteHtml, excerptOf, renderMarkdown } from './markdown.ts'
import { addressKey, createPace } from './pace.ts'
import { createSandbox } from './sandbox.ts'
import { shapeOf } from './shape.ts'
import { sanitiseSvg } from './svg.ts'

describe('renderMarkdown', () => {
  test('renders the usual markdown', () => {
    const html = renderMarkdown('**bold** and *soft*\nnext line\n\n- one\n- two')

    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<em>soft</em>')
    expect(html).toContain('<br>')
    expect(html).toContain('<li>one</li>')
  })

  test('shows typed html as text instead of running it', () => {
    const html = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>')

    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;')
  })

  test('keeps only web and mail links and marks them as user content', () => {
    const html = renderMarkdown('[bad](javascript:alert(1)) [good](https://example.org)')

    expect(html).not.toContain('javascript:')
    expect(html).toContain('href="https://example.org"')
    expect(html).toContain('rel="nofollow ugc noopener noreferrer"')
  })

  test('keeps uploaded pictures and drops pictures from elsewhere', () => {
    const html = renderMarkdown('![mine](/api/images/abc123) ![theirs](https://tracker.example/x.png)')

    expect(html).toContain('src="/api/images/abc123"')
    expect(html).not.toContain('tracker.example')
    expect(absoluteHtml(html, 'https://c.example')).toContain('src="https://c.example/api/images/abc123"')
  })

  test('pushes headings below the page headings', () => {
    expect(renderMarkdown('# Big')).toBe('<h4>Big</h4>')
  })
})

describe('addressKey', () => {
  test('counts one IPv6 network as one visitor', () => {
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9')
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2')
    expect(addressKey('2001:0db8:1:2::1')).toBe('2001:db8:1:2')
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0')
    expect(addressKey('::1')).toBe('0:0:0:0')
  })
})

describe('excerptOf', () => {
  test('strips markup and cuts long text', () => {
    expect(excerptOf('**Hi** [there](https://e.org) ![x](/api/images/a)')).toBe('Hi there')
    expect(excerptOf('word '.repeat(100), 20)).toHaveLength(20)
  })
})

describe('sanitiseSvg', () => {
  test('removes scripts, handlers, links and outside references', () => {
    const clean = sanitiseSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)">' +
        '<script>alert(1)</script><circle r="4" onclick="x()"/>' +
        '<a href="javascript:alert(1)"><text>hi</text></a>' +
        '<image href="https://tracker.example/x.png"/><foreignObject><div>x</div></foreignObject></svg>',
    )

    expect(clean).toContain('<circle r="4"/>')
    expect(clean).toContain('viewBox="0 0 10 10"')
    expect(clean).not.toMatch(/script|onload|onclick|javascript|tracker|foreignObject|<a /i)
  })

  test('drops styling that points outside the drawing but keeps the rest', () => {
    const clean = sanitiseSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs>' +
        '<rect width="4" height="4" style="fill:url(https://evil.example/x)"/>' +
        '<rect width="3" height="3" fill="url( \'//evil.example/y\' )"/>' +
        '<rect width="2" height="2" filter="url(https://evil.example/z#f)"/>' +
        '<rect width="1" height="1" fill="url(#g)" style="stroke:#333"/></svg>',
    )

    expect(clean).not.toContain('evil.example')
    expect(clean).toContain('fill="url(#g)"')
    expect(clean).toContain('stroke:#333')
  })

  test('refuses drawings that are huge or nested without end, quickly', () => {
    const started = Date.now()
    const deep = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(30_000)}<rect/>${'</g>'.repeat(30_000)}</svg>`
    const unclosed = `<svg xmlns="http://www.w3.org/2000/svg">${'<g '.repeat(60_000)}`
    const wide = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="1" height="1"/>'.repeat(20_000)}</svg>`

    expect(sanitiseSvg(deep)).toBeUndefined()
    expect(sanitiseSvg(unclosed)).toBeUndefined()
    expect(sanitiseSvg(wide)).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  test('drops image-set and other outside addresses in styling', () => {
    const clean = sanitiseSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" ' +
        'style="background-image:image-set(\'https://evil.example/a.png\' 1x)"/></svg>',
    )

    expect(clean).toContain('<rect')
    expect(clean).not.toContain('evil.example')
  })

  test('keeps colours and moves, drops other functions in styling', () => {
    const clean = sanitiseSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs>' +
        '<rect width="1" height="1" fill="url(#g)" transform="translate(1 2) rotate(45)" style="fill:rgb(1,2,3)"/>' +
        '<circle r="1" style="background:src(\'https:evil.example\')"/>' +
        '<ellipse rx="1" ry="1" style="background:cross-fade(red, blue)"/></svg>',
    )

    expect(clean).toContain('url(#g)')
    expect(clean).toContain('translate(1 2) rotate(45)')
    expect(clean).toContain('rgb(1,2,3)')
    expect(clean).not.toContain('evil.example')
    expect(clean).not.toContain('cross-fade')
  })

  test('refuses what is not a drawing', () => {
    expect(sanitiseSvg('<p>hello</p>')).toBeUndefined()
    expect(sanitiseSvg('<svg><script>alert(1)</script></svg>')).toBeUndefined()
  })
})

describe('markdown that tries to be expensive', () => {
  const quick = (markdown: string): string => {
    const started = Date.now()
    const html = renderMarkdown(markdown)
    expect(Date.now() - started).toBeLessThan(2000)

    return html
  }

  test('a wide table is shown as text instead of a million cells', () => {
    const html = quick(`${'|'.repeat(300)}\n${'-|'.repeat(300)}\n${'|\n'.repeat(200)}`)

    expect(html).not.toContain('<td')
    expect(html.length).toBeLessThan(20_000)
  })

  test('the largest allowed input cannot blow up through a table', () => {
    const html = quick(`${'|'.repeat(2000)}\n${'-|'.repeat(2000)}\n${'|\n'.repeat(6000)}`)

    expect(html).not.toContain('<td')
  })

  test('an ordinary table still works', () => {
    const html = quick('| Flour | Water |\n| --- | --- |\n| 500 g | 350 g |\n| 1 kg | 700 g |')

    expect(html).toContain('<td>500 g</td>')
  })

  test('what links add to the markup counts towards the ceiling', () => {
    expect(quick('http://a.b '.repeat(1800)).length).toBeLessThanOrEqual(120_000)
    expect(quick('http://a.b '.repeat(1800))).not.toContain('<a ')
    expect(quick('http://a.b '.repeat(20))).toContain('<a ')
  })

  test('text that grows when escaped is cut to fit', () => {
    expect(quick('"'.repeat(20_000)).length).toBeLessThanOrEqual(80_000)
    expect(quick('&'.repeat(20_000)).length).toBeLessThanOrEqual(80_000)
  })

  test('quotes stop nesting after a few levels', () => {
    const html = quick(`${'> '.repeat(9000)}deep`)

    expect(html.split('<blockquote>').length - 1).toBeLessThanOrEqual(6)
    expect(html).toContain('deep')
  })

  test('markup that nests too deep or runs too long falls back to plain text', () => {
    const nested = Array.from({ length: 120 }, (_, level) => `${'  '.repeat(level)}- item`).join('\n')
    const many = '*a* '.repeat(4900)

    expect(quick(nested)).not.toContain('<li>')
    expect(quick(many)).not.toContain('<em>')
    expect(quick(many)).toContain('*a*')
  })
})

describe('the sandbox', () => {
  const HEAVY = '!_0'.repeat(6667)

  test('renders in a worker, gives up on costly input and stays usable', async () => {
    const sandbox = createSandbox({ timeout_ms: 400, budget_ms: 700 })
    const ask = (text: string, account_id: string) => sandbox.run({ kind: 'markdown', text, account_id })

    expect((await ask('hi **there**', 'anna')).value).toBe('<p>hi <strong>there</strong></p>')

    const started = Date.now()
    expect(await ask(HEAVY, 'mallory')).toEqual({ value: undefined, busy: false })
    expect(await ask(HEAVY, 'mallory')).toEqual({ value: undefined, busy: false })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(await ask('hi', 'mallory')).toEqual({ value: undefined, busy: true })

    const burst = await Promise.all(Array.from({ length: 12 }, () => ask(HEAVY, 'eve')))
    expect(burst.filter((answer) => !answer.busy).length).toBe(1)

    expect((await ask('still *here*', 'anna')).value).toBe('<p>still <em>here</em></p>')
    expect(
      (
        await sandbox.run({
          kind: 'svg',
          text: `<svg>${'< <g>'.repeat(12_000)}<rect/></svg>`,
          account_id: 'bo',
        })
      ).value,
    ).toBeUndefined()
    expect(
      (
        await sandbox.run({
          kind: 'svg',
          text: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>',
          account_id: 'cy',
        })
      ).value,
    ).toContain('<rect')
    sandbox.close()
  }, 20_000)
})

describe('addressKey', () => {
  test('counts one IPv6 network as one visitor', () => {
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9')
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2')
    expect(addressKey('2001:0db8:1:2::1')).toBe('2001:db8:1:2')
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0')
    expect(addressKey('::1')).toBe('0:0:0:0')
  })
})

describe('excerptOf', () => {
  test('stays quick on text made to be slow', () => {
    const started = Date.now()
    excerptOf('!['.repeat(10_000))
    excerptOf('['.repeat(20_000))

    expect(Date.now() - started).toBeLessThan(200)
  })
})

describe('shapeOf', () => {
  test('counts tags that a stray bracket tries to hide', () => {
    expect(shapeOf(`<svg>${'< <g>'.repeat(500)}</svg>`)).toEqual({ tags: 501, depth: 501 })
  })
})

describe('createPace', () => {
  test('lets a few through a minute, per person', () => {
    const may = createPace(3)

    expect([0, 1, 2, 3].map((second) => may('anna', second * 1000))).toEqual([true, true, true, false])
    expect(may('bo', 3000)).toBe(true)
    expect(may('anna', 59_000)).toBe(false)
    expect(may('anna', 61_500)).toBe(true)
  })
})

describe('diffWords', () => {
  test('marks what was removed and added', () => {
    expect(diffWords('bake for 20 minutes', 'bake for 25 minutes exactly')).toEqual([
      { op: 'same', text: 'bake for ' },
      { op: 'removed', text: '20' },
      { op: 'added', text: '25' },
      { op: 'same', text: ' minutes' },
      { op: 'added', text: ' exactly' },
    ])
  })
})
