import { Marked } from 'marked'

import { escape } from '../html.ts'
import { newPurifier } from './purify.ts'
import { shapeOf } from './shape.ts'

const MAX_CELLS = 400

const MAX_QUOTE_DEPTH = 6

const MAX_HTML = 80_000

const MAX_TAGS = 3000

const MAX_DEPTH = 40

const IMAGE_SRC = /^\/api\/images\/[a-z0-9]+$/

const LINK_HREF = /^(https?:\/\/|mailto:)/i

const TAGS = [
  'p',
  'br',
  'strong',
  'em',
  'del',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'code',
  'pre',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]

const purifier = newPurifier()

purifier.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName === 'A') {
    const href = node.getAttribute('href') ?? ''
    if (!LINK_HREF.test(href)) node.removeAttribute('href')
    node.setAttribute('rel', 'nofollow ugc noopener noreferrer')
    node.setAttribute('target', '_blank')
  }

  if (node.nodeName === 'IMG') {
    if (IMAGE_SRC.test(node.getAttribute('src') ?? '')) node.setAttribute('loading', 'lazy')
    else node.remove()
  }
})

const heavyTable = (src: string): boolean => {
  const stop = src.search(/\n[ \t]*\n/)
  const block = stop === -1 ? src : src.slice(0, stop)
  const header = block.split('\n', 1)[0] ?? ''

  return header.split('|').length * block.split('\n').length > MAX_CELLS
}

const DEEP_QUOTE = new RegExp(`^((?:[ \\t]{0,3}>[ \\t]?){${MAX_QUOTE_DEPTH}})(?:[ \\t]{0,3}>[ \\t]?)+`, 'gm')

const marked = new Marked({
  gfm: true,
  breaks: true,
  tokenizer: {
    table: (src) => (heavyTable(src) ? undefined : false),
  },
  renderer: {
    html: ({ text }) => escape(text),
    heading({ tokens, depth }) {
      const level = Math.min(depth + 3, 6)

      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`
    },
  },
})

const plainOf = (markdown: string): string => `<p>${escape(markdown).replaceAll('\n', '<br>')}</p>`

export const plainHtml = (markdown: string): string => {
  const whole = plainOf(markdown)

  return whole.length > MAX_HTML ? plainOf(`${markdown.slice(0, MAX_HTML / 8)}…`) : whole
}

const draft = (markdown: string): string | undefined => {
  try {
    return marked.parse(markdown.replaceAll(DEEP_QUOTE, '$1'), { async: false })
  } catch {
    return undefined
  }
}

const light = (html: string): boolean => {
  if (html.length > MAX_HTML) return false

  const shape = shapeOf(html)

  return shape.tags <= MAX_TAGS && shape.depth <= MAX_DEPTH
}

export const renderMarkdown = (markdown: string): string => {
  const drafted = draft(markdown)
  if (drafted === undefined || !light(drafted)) return plainHtml(markdown)

  const cleaned = purifier
    .sanitize(drafted, {
      ALLOWED_TAGS: TAGS,
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'start', 'align'],
      ALLOW_DATA_ATTR: false,
    })
    .trim()

  return cleaned.length > MAX_HTML ? plainHtml(markdown) : cleaned
}

export const absoluteHtml = (html: string, publicUrl: string): string =>
  html.replaceAll('src="/api/images/', `src="${publicUrl}/api/images/`)

export const excerptOf = (markdown: string, length = 160): string => {
  const plain = markdown
    .slice(0, length * 4)
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[*_`>#~]+/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()

  return plain.length > length ? `${plain.slice(0, length - 1).trimEnd()}…` : plain
}
