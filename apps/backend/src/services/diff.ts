import type { DiffPart } from '@oratorium/shared'

const MAX_CELLS = 4_000_000

const wordsOf = (text: string): string[] => text.match(/\s+|[^\s]+/g) ?? []

const push = (parts: DiffPart[], op: DiffPart['op'], text: string): void => {
  const last = parts.at(-1)
  if (last?.op === op) last.text += text
  else parts.push({ op, text })
}

const lengthsOf = (a: string[], b: string[]): Uint32Array => {
  const width = b.length + 1
  const lengths = new Uint32Array((a.length + 1) * width)

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        a[i] === b[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0)
    }
  }

  return lengths
}

const walk = (a: string[], b: string[], lengths: Uint32Array): DiffPart[] => {
  const width = b.length + 1
  const parts: DiffPart[] = []
  let i = 0
  let j = 0

  while (i < a.length && j < b.length) {
    const left = a[i] ?? ''
    const right = b[j] ?? ''

    if (left === right) {
      push(parts, 'same', left)
      i += 1
      j += 1
    } else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
      push(parts, 'removed', left)
      i += 1
    } else {
      push(parts, 'added', right)
      j += 1
    }
  }
  if (i < a.length) push(parts, 'removed', a.slice(i).join(''))
  if (j < b.length) push(parts, 'added', b.slice(j).join(''))

  return parts
}

export const diffWords = (before: string, after: string): DiffPart[] => {
  const a = wordsOf(before)
  const b = wordsOf(after)

  if ((a.length + 1) * (b.length + 1) > MAX_CELLS) {
    return [
      { op: 'removed', text: before },
      { op: 'added', text: after },
    ]
  }

  return walk(a, b, lengthsOf(a, b))
}
