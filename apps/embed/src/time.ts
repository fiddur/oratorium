const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['minute', 60],
  ['hour', 3600],
  ['day', 86_400],
]

export const relativeTime = (iso: string, lang: string, now: number = Date.now()): string => {
  const seconds = Math.round((Date.parse(iso) - now) / 1000)
  const age = Math.abs(seconds)

  if (age > 30 * 86_400) {
    return new Date(iso).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })
  }

  const format = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' })
  const [unit, size] = STEPS.findLast(([, least]) => age >= least) ?? ['minute', 60]

  return age < 60 ? format.format(0, 'minute') : format.format(Math.round(seconds / size), unit)
}

export const fullTime = (iso: string, lang: string): string =>
  new Date(iso).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export const localeOf = (wanted: string): string => {
  try {
    return Intl.getCanonicalLocales(wanted.trim().replaceAll('_', '-'))[0] ?? 'en'
  } catch {
    return 'en'
  }
}
