import { Marked } from 'marked'

import { escape } from '../html.ts'
import { newPurifier } from './purify.ts'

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

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => escape(text),
    heading({ tokens, depth }) {
      const level = Math.min(depth + 3, 6)

      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`
    },
  },
})

export const renderMarkdown = (markdown: string): string =>
  purifier
    .sanitize(marked.parse(markdown, { async: false }), {
      ALLOWED_TAGS: TAGS,
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'start', 'align'],
      ALLOW_DATA_ATTR: false,
    })
    .trim()

export const absoluteHtml = (html: string, publicUrl: string): string =>
  html.replaceAll('src="/api/images/', `src="${publicUrl}/api/images/`)

export const excerptOf = (markdown: string, length = 160): string => {
  const plain = markdown
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[*_`>#~]+/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()

  return plain.length > length ? `${plain.slice(0, length - 1).trimEnd()}…` : plain
}
