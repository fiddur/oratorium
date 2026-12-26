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

  return async <Result>(work: () => Promise<Result>): Promise<Result | 'full'> => {
    if (waiting.length >= maxWaiting) return 'full'

    await enter()
    try {
      return await work()
    } finally {
      leave()
    }
  }
}

export interface Lanes {
  all: number
  each: number[]
  waiting: number
  waiting_each: number
}

interface Waiting {
  keys: string[]
  go: () => void
}

export const createLanes = ({ all, each, waiting: mostWaiting, waiting_each }: Lanes) => {
  const busy = new Map<string, number>()
  const waiting: Waiting[] = []
  let total = 0

  const count = (keys: string[], by: number): void => {
    total += by
    for (const key of keys) {
      const now = (busy.get(key) ?? 0) + by
      if (now === 0) busy.delete(key)
      else busy.set(key, now)
    }
  }

  const free = (keys: string[]): boolean =>
    total < all && keys.every((key, index) => (busy.get(key) ?? 0) < (each[index] ?? all))

  const next = (): void => {
    for (let index = 0; index < waiting.length && total < all;) {
      const one = waiting[index]
      if (one === undefined || !free(one.keys)) {
        index += 1
        continue
      }

      waiting.splice(index, 1)
      count(one.keys, 1)
      one.go()
    }
  }

  return async <Result>(names: string[], work: () => Promise<Result>): Promise<Result | 'full'> => {
    const keys = names.map((name, index) => `${index} ${name}`)
    if (free(keys)) count(keys, 1)
    else {
      const alike = waiting.filter((one) => one.keys[0] === keys[0]).length
      if (waiting.length >= mostWaiting || alike >= waiting_each) return 'full'

      await new Promise<void>((go) => waiting.push({ keys, go }))
    }

    try {
      return await work()
    } finally {
      count(keys, -1)
      next()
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
