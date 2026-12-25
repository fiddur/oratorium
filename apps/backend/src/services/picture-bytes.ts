export type Kind = 'jpeg' | 'png' | 'gif' | 'webp' | 'heif'

const has = (bytes: Buffer, text: string, at = 0): boolean =>
  bytes.subarray(at, at + text.length).toString('latin1') === text

const PNG_START = '\u0089PNG\r\n\u001a\n'

const KINDS: [Kind, (bytes: Buffer) => boolean][] = [
  ['jpeg', (bytes) => has(bytes, '\u00ff\u00d8\u00ff')],
  ['png', (bytes) => has(bytes, PNG_START)],
  ['gif', (bytes) => has(bytes, 'GIF87a') || has(bytes, 'GIF89a')],
  ['webp', (bytes) => has(bytes, 'RIFF') && has(bytes, 'WEBP', 8)],
  ['heif', (bytes) => has(bytes, 'ftyp', 4) && (has(bytes, 'avif', 8) || has(bytes, 'avis', 8))],
]

export const kindOf = (bytes: Buffer): Kind | undefined => KINDS.find(([, matches]) => matches(bytes))?.[0]

const REPEATED = new Set(['IDAT'])

const ONCE = new Set(['IHDR', 'PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'eXIf', 'IEND'])

const SMALL_CHUNK = 100_000

export const leanPng = (bytes: Buffer): Buffer | undefined => {
  const kept: Buffer[] = [bytes.subarray(0, PNG_START.length)]
  const seen = new Set<string>()
  let at = PNG_START.length

  while (at + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(at)
    const type = bytes.subarray(at + 4, at + 8).toString('latin1')
    const end = at + 12 + size
    if (end > bytes.length) return undefined

    const wanted = REPEATED.has(type) || (ONCE.has(type) && !seen.has(type) && size <= SMALL_CHUNK)
    if (wanted) kept.push(bytes.subarray(at, end))
    seen.add(type)
    if (type === 'IEND') return Buffer.concat(kept)

    at = end
  }

  return undefined
}
