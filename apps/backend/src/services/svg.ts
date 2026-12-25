import { newPurifier, purifyWindow } from './purify.ts'

const purifier = newPurifier()

purifier.addHook('afterSanitizeAttributes', (node) => {
  for (const name of ['href', 'xlink:href']) {
    const value = node.getAttribute(name)
    if (value !== null && !value.trim().startsWith('#')) node.removeAttribute(name)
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
