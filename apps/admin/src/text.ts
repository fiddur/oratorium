import { RESERVED_IDS, SLUG_RE } from '@oratorium/shared'

const MINUTE = 60_000

const HOUR = 60 * MINUTE

const DAY = 24 * HOUR

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

export const countOf = plural

const dateOf = (at: Date, now: Date): string =>
  at.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })

export const whenOf = (iso: string, now = new Date()): string => {
  const at = new Date(iso)
  const ago = now.getTime() - at.getTime()

  if (ago < MINUTE) return 'Just now'
  if (ago < HOUR) return `${plural(Math.floor(ago / MINUTE), 'minute', 'minutes')} ago`
  if (ago < DAY) return `${plural(Math.floor(ago / HOUR), 'hour', 'hours')} ago`
  if (ago < 2 * DAY) return 'Yesterday'
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)} days ago`

  return dateOf(at, now)
}

export const exactOf = (iso: string): string =>
  new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

export const dayOf = (iso: string): string => dateOf(new Date(iso), new Date())

const UNITS = ['bytes', 'kB', 'MB', 'GB'] as const

export const sizeOf = (bytes: number): string => {
  const step = Math.min(UNITS.length - 1, bytes < 1 ? 0 : Math.floor(Math.log10(bytes) / 3))
  const scaled = bytes / 1000 ** step

  return `${step === 0 || scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1)} ${UNITS[step] ?? 'bytes'}`
}

export const hostOf = (address: string): string => {
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

export const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)

export const editedOf = (version_count: number): string | undefined => {
  const edits = version_count - 1
  if (edits < 1) return undefined

  return edits === 1 ? 'edited once' : edits === 2 ? 'edited twice' : `edited ${edits} times`
}

export const slugProblem = (id: string, what: string): string | undefined =>
  RESERVED_IDS.includes(id)
    ? `The ${what} “${id}” is used by Oratorium itself. Pick another one.`
    : SLUG_RE.test(id)
      ? undefined
      : `The ${what} can hold lowercase letters, digits and hyphens, and starts with a letter or digit.`

export const pick = <Entry extends { id: string }>(
  entries: Entry[] | undefined,
  id: string | undefined,
): { adding: boolean; chosen: Entry | undefined } => {
  const adding = id === 'new' || (id === undefined && entries?.length === 0)
  const wanted = id ?? entries?.[0]?.id

  return { adding, chosen: adding ? undefined : entries?.find((entry) => entry.id === wanted) }
}
