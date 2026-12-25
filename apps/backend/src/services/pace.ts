const FORGET_ABOVE = 20_000

export const createPace = (limit: number, windowMs = 60_000) => {
  const seen = new Map<string, number[]>()

  return (key: string, at: number): boolean => {
    if (seen.size > FORGET_ABOVE) seen.clear()

    const recent = (seen.get(key) ?? []).filter((time) => time > at - windowMs)
    const allowed = recent.length < limit
    seen.set(key, allowed ? [...recent, at] : recent)

    return allowed
  }
}
