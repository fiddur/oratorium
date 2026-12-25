import { newPurifier, purifyWindow } from './purify.ts'

const purifier = newPurifier()

const OUTSIDE = /url\s*\(\s*["']?\s*[^#"'\s)]|\\|@import|expression/i

purifier.addHook('afterSanitizeAttributes', (node) => {
  for (const { name, value } of Array.from(node.attributes)) {
    const link = name === 'href' || name === 'xlink:href'
    if (link ? !value.trim().startsWith('#') : OUTSIDE.test(value)) node.removeAttribute(name)
  }
})

export const sanitiseSvg = (source: string): string | undefined => {
  const body = purifier.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['style', 'a', 'image', 'foreignObject'],
    RETURN_DOM: true,
  })

  const root = body?.firstElementChild ?? undefined
  if (root === undefined || root.nodeName.toLowerCase() !== 'svg') return undefined
  if (root.childElementCount === 0) return undefined

  return new purifyWindow.XMLSerializer().serializeToString(root)
}
