import { Worker } from 'node:worker_threads'

export interface Job {
  kind: 'markdown' | 'svg'
  text: string
  account_id: string
}

export interface Sandboxed {
  value: string | undefined
  busy: boolean
}

export type Sandbox = (job: Job) => Promise<Sandboxed>

interface Waiting {
  job: Job
  since: number
  done: (answer: Sandboxed) => void
}

interface Spent {
  at: number
  cost: number
}

interface Options {
  timeout_ms?: number
  budget_ms?: number
  memory_mb?: number
}

const WORKER = new URL('./sandbox-worker.ts', import.meta.url)

const WINDOW_MS = 60_000

const MAX_WAITING = 100

const MAX_WAIT_MS = 10_000

const FORGET_ABOVE = 20_000

export const createSandbox = ({ timeout_ms = 1000, budget_ms = 3000, memory_mb = 256 }: Options = {}) => {
  const queue: Waiting[] = []
  const spent = new Map<string, Spent[]>()
  const reserved = new Map<string, number>()
  let worker: Worker | undefined = undefined
  let ready = false
  let current: Waiting | undefined = undefined
  let started = 0
  let timer: NodeJS.Timeout | undefined = undefined

  const recent = (key: string): Spent[] =>
    (spent.get(key) ?? []).filter((entry) => entry.at > performance.now() - WINDOW_MS)

  const left = (key: string): boolean =>
    recent(key).reduce((sum, entry) => sum + entry.cost, 0) + (reserved.get(key) ?? 0) * timeout_ms <
    budget_ms

  const release = (key: string): void => {
    const held = (reserved.get(key) ?? 1) - 1
    if (held > 0) reserved.set(key, held)
    else reserved.delete(key)
  }

  const turnAway = (waiting: Waiting): void => {
    release(waiting.job.account_id)
    waiting.done({ value: undefined, busy: true })
  }

  const charge = (key: string, cost: number): void => {
    if (spent.size > FORGET_ABOVE) spent.clear()
    spent.set(key, [...recent(key), { at: performance.now(), cost }])
  }

  const retire = (): void => {
    const old = worker
    worker = undefined
    ready = false
    void old?.terminate()
  }

  const finish = (value: string | undefined): void => {
    clearTimeout(timer)
    const waiting = current
    current = undefined
    if (waiting !== undefined) {
      release(waiting.job.account_id)
      charge(waiting.job.account_id, performance.now() - started)
      waiting.done({ value, busy: false })
    }
    pump()
  }

  const failed = (): void => {
    const stillStarting = !ready
    retire()
    if (stillStarting) queue.splice(0).forEach(turnAway)
    finish(undefined)
  }

  const hire = (): Worker => {
    const made = new Worker(WORKER, { resourceLimits: { maxOldGenerationSizeMb: memory_mb } })
    made.unref()
    made.on('message', (message: unknown) => {
      if (made !== worker) return
      if (ready) return finish(typeof message === 'string' ? message : undefined)

      ready = true
      pump()
    })
    made.on('error', () => {
      if (made === worker) failed()
    })

    return made
  }

  const pump = (): void => {
    while (queue[0] !== undefined && queue[0].since < performance.now() - MAX_WAIT_MS) {
      queue.splice(0, 1).forEach(turnAway)
    }
    if (current !== undefined || queue.length === 0) return

    worker ??= hire()
    if (!ready) return

    current = queue.shift()
    if (current === undefined) return

    started = performance.now()
    const owner = current.job.account_id
    timer = setTimeout(() => {
      retire()
      const [theirs, others] = [
        queue.filter((waiting) => waiting.job.account_id === owner),
        queue.filter((waiting) => waiting.job.account_id !== owner),
      ]
      queue.splice(0, queue.length, ...others)
      theirs.forEach(turnAway)
      finish(undefined)
    }, timeout_ms)
    worker.postMessage({ kind: current.job.kind, text: current.job.text })
  }

  const run: Sandbox = (job) =>
    new Promise((done) => {
      if (!left(job.account_id) || queue.length >= MAX_WAITING) return done({ value: undefined, busy: true })

      reserved.set(job.account_id, (reserved.get(job.account_id) ?? 0) + 1)
      queue.push({ job, done, since: performance.now() })
      pump()
    })

  return { run, close: retire }
}
