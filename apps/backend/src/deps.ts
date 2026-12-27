import type { MailSecurity } from '@oratorium/shared'

import type { Config } from './config.ts'
import type { Database } from './db/client.ts'
import type { Sandbox } from './services/sandbox.ts'

export interface Mail {
  to: string[]
  subject: string
  text: string
}

export interface MailServer {
  host: string
  port: number
  security: MailSecurity
  check_certificate: boolean
  user: string
  password: string
  from: { name: string; address: string }
}

export interface Deps {
  db: Database
  config: Config
  now: () => Date
  fetch: typeof fetch
  public_host: (hostname: string) => Promise<boolean>
  sandbox: Sandbox
  send_mail: (server: MailServer, mail: Mail, options?: { hurry: boolean }) => Promise<void>
  warn: (message: string) => void
  wait: (ms: number) => Promise<void>
}
