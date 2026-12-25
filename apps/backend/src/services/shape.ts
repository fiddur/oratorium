const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'area', 'base', 'source', 'wbr'])

export interface Shape {
  tags: number
  depth: number
}

export const shapeOf = (markup: string): Shape => {
  let tags = 0
  let depth = 0
  let deepest = 0
  let at = markup.indexOf('<')

  while (at !== -1) {
    const end = markup.indexOf('>', at)
    if (end === -1) break

    const closing = markup[at + 1] === '/'
    const start = at + (closing ? 2 : 1)
    const name = /^[a-zA-Z][^\s/>]*/.exec(markup.slice(start, Math.min(end, start + 40)))?.[0]

    if (name !== undefined) {
      tags += 1
      if (closing) depth = Math.max(0, depth - 1)
      else if (markup[end - 1] !== '/' && !VOID.has(name.toLowerCase())) {
        depth += 1
        deepest = Math.max(deepest, depth)
      }
    }
    at = markup.indexOf('<', end)
  }

  return { tags, depth: deepest }
}
