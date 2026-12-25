const escapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export const escape = (text: string): string =>
  text.replaceAll(/[&<>"']/g, (letter) => escapes[letter] ?? letter)

export interface Html {
  readonly html: string
}

export const raw = (text: string): Html => ({ html: text })

type Value = string | number | null | undefined | false | Html | readonly Value[]

const render = (value: Value): string => {
  if (value === null || value === undefined || value === false) return ''
  if (typeof value === 'string') return escape(value)
  if (typeof value === 'number') return String(value)
  if ('html' in value) return value.html

  return value.map(render).join('')
}

export const html = (strings: TemplateStringsArray, ...values: Value[]): Html => ({
  html: strings.reduce(
    (out, part, index) => out + part + (index < values.length ? render(values[index]) : ''),
    '',
  ),
})

export const lines = (text: string): Html => raw(escape(text).replaceAll('\n', '<br>'))

export const paragraphs = (text: string, inline: (block: string) => Html = lines): Html =>
  raw(
    text
      .split(/\n\s*\n/)
      .map((block) => block.trim())
      .filter((block) => block !== '')
      .map((block) => `<p>${inline(block).html}</p>`)
      .join(''),
  )

export const scriptJson = (value: unknown): Html =>
  raw(JSON.stringify(value).replaceAll('<', String.raw`\u003c`))
