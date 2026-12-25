const FORGET_ABOVE = 20_000

export const createPace = (limit: number, windowMs = 60_000) => {
  const seen = new Map<string, number[]>()

  const tidy = (at: number): void => {
    for (const [key, times] of seen) {
      if (!times.some((time) => time > at - windowMs)) seen.delete(key)
    }
    if (seen.size > FORGET_ABOVE) seen.clear()
  }

  return (key: string, at: number): boolean => {
    if (seen.size > FORGET_ABOVE) tidy(at)

    const recent = (seen.get(key) ?? []).filter((time) => time > at - windowMs)
    const allowed = recent.length < limit
    seen.set(key, allowed ? [...recent, at] : recent)

    return allowed
  }
}

export const createAllowance = (limit: number, windowMs: number) => {
  const used = new Map<string, { at: number; cost: number }[]>()

  return (key: string, at: number, cost: number): boolean => {
    if (used.size > FORGET_ABOVE) used.clear()

    const recent = (used.get(key) ?? []).filter((entry) => entry.at > at - windowMs)
    const allowed = recent.reduce((sum, entry) => sum + entry.cost, 0) + cost <= limit
    used.set(key, allowed ? [...recent, { at, cost }] : recent)

    return allowed
  }
}

export const createGate = (limit: number, maxWaiting: number) => {
  const waiting: (() => void)[] = []
  let busy = 0

  const enter = (): Promise<void> => {
    if (busy < limit) {
      busy += 1

      return Promise.resolve()
    }

    return new Promise((go) => waiting.push(go))
  }

  const leave = (): void => {
    const next = waiting.shift()
    if (next === undefined) busy -= 1
    else next()
  }

  return async <Result>(work: () => Promise<Result>): Promise<Result | undefined> => {
    if (waiting.length >= maxWaiting) return undefined

    await enter()
    try {
      return await work()
    } finally {
      leave()
    }
  }
}

const groupsOf = (address: string): string[] => {
  const [head = '', tail = ''] = address.split('::')
  const start = head === '' ? [] : head.split(':')
  const end = tail === '' ? [] : tail.split(':')
  const gap = address.includes('::') ? Math.max(0, 8 - start.length - end.length) : 0

  return [...start, ...Array.from({ length: gap }, () => '0'), ...end]
}

export const addressKey = (address: string): string => {
  if (!address.includes(':')) return address
  if (address.includes('.')) return address.slice(address.lastIndexOf(':') + 1)

  return groupsOf(address.toLowerCase())
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')
}
