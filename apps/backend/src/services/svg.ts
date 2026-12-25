import { newPurifier, purifyWindow } from './purify.ts'
import { shapeOf } from './shape.ts'

const MAX_BYTES = 300_000

const MAX_TAGS = 4000

const MAX_DEPTH = 64

const purifier = newPurifier()

const OUTSIDE = /url\s*\(\s*["']?\s*[^#"'\s)]|\\|@import|expression|\/\//i

purifier.addHook('afterSanitizeAttributes', (node) => {
  for (const { name, value } of Array.from(node.attributes)) {
    const link = name === 'href' || name === 'xlink:href'
    const outside = !name.startsWith('xmlns') && OUTSIDE.test(value)
    if (link ? !value.trim().startsWith('#') : outside) node.removeAttribute(name)
  }
})

const light = (source: string): boolean => {
  if (source.length > MAX_BYTES) return false

  const shape = shapeOf(source)

  return shape.tags <= MAX_TAGS && shape.depth <= MAX_DEPTH
}

const clean = (source: string): Element | undefined => {
  try {
    const body = purifier.sanitize(source, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['style', 'a', 'image', 'foreignObject'],
      RETURN_DOM: true,
    })

    return body?.firstElementChild ?? undefined
  } catch {
    return undefined
  }
}

export const sanitiseSvg = (source: string): string | undefined => {
  const root = light(source) ? clean(source) : undefined
  if (root === undefined || root.nodeName.toLowerCase() !== 'svg') return undefined
  if (root.childElementCount === 0) return undefined

  return new purifyWindow.XMLSerializer().serializeToString(root)
}
