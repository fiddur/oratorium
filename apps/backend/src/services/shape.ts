const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'area', 'base', 'source', 'wbr'])

export interface Shape {
  tags: number
  depth: number
}

const opens = (markup: string, at: number): boolean => {
  const name = /^[a-zA-Z][^\s/>]*/.exec(markup.slice(at + 1, at + 40))?.[0]
  if (name === undefined) return false

  const end = markup.indexOf('>', at)

  return end === -1 || (markup[end - 1] !== '/' && !VOID.has(name.toLowerCase()))
}

export const shapeOf = (markup: string): Shape => {
  let tags = 0
  let depth = 0
  let deepest = 0

  for (let at = markup.indexOf('<'); at !== -1; at = markup.indexOf('<', at + 1)) {
    const next = markup[at + 1] ?? ''
    if (next === '/') depth = Math.max(0, depth - 1)
    else if (/[a-zA-Z]/.test(next)) {
      tags += 1
      if (opens(markup, at)) {
        depth += 1
        deepest = Math.max(deepest, depth)
      }
    }
  }

  return { tags, depth: deepest }
}
