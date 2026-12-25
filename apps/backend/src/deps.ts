import type { Config } from './config.ts'
import type { Database } from './db/client.ts'
import type { Sandbox } from './services/sandbox.ts'

export interface Mail {
  to: string[]
  subject: string
  text: string
}

export interface Deps {
  db: Database
  config: Config
  now: () => Date
  fetch: typeof fetch
  public_host: (hostname: string) => Promise<boolean>
  sandbox: Sandbox
  send_mail: ((mail: Mail) => Promise<void>) | undefined
  warn: (message: string) => void
  wait: (ms: number) => Promise<void>
}
