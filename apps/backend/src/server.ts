import path from 'node:path'

import type { Deps } from './deps.ts'

import { buildApp } from './app.ts'
import { readConfig } from './config.ts'
import { createDb } from './db/client.ts'
import { runMigrations } from './db/migrate.ts'
import { sendMail } from './mail.ts'
import { adminExists } from './services/accounts.ts'
import { checkReplies, createMemory } from './services/fedi-replies.ts'
import { resumeShares } from './services/fediverse.ts'
import { importMail } from './services/mail-import.ts'
import { isPublicHost } from './services/net.ts'
import { createPace } from './services/pace.ts'
import { endLapsed } from './services/push.ts'
import { createSandbox } from './services/sandbox.ts'

const READ_EVERY_MS = 60_000

const NOTICES_AN_HOUR = 20

const config = readConfig(process.env)
const handle = createDb({ url: path.join(config.data_dir, 'oratorium.sqlite') })
runMigrations(handle)

const sandbox = createSandbox()

const deps: Deps = {
  db: handle.db,
  config,
  now: () => new Date(),
  fetch,
  public_host: isPublicHost,
  sandbox: sandbox.run,
  send_mail: sendMail,
  warn: (message) => app.log.warn(message),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

const app = buildApp(deps, { logger: true })
importMail({ ...deps, tell: (message) => app.log.info(message) }, process.env)

const mayNotify = createPace(NOTICES_AN_HOUR, 3_600_000)
const memory = createMemory()
const reading = { busy: false }
const reader = setInterval(() => {
  if (reading.busy) return

  void endLapsed(deps).catch((failure: unknown) =>
    app.log.warn(`Could not end lapsed push devices: ${String(failure)}`),
  )
  reading.busy = true
  void resumeShares(deps)
    .then(() => checkReplies(deps, (siteId) => mayNotify(siteId, Date.now()), memory))
    .catch((failure: unknown) => app.log.warn(`Could not read fediverse replies: ${String(failure)}`))
    .then(() => {
      reading.busy = false
    })
}, READ_EVERY_MS)
reader.unref()

const stop = async () => {
  clearInterval(reader)
  await app.close()
  sandbox.close()
  handle.close()
  process.exit(0)
}

process.on('SIGTERM', () => void stop())
process.on('SIGINT', () => void stop())

await app.listen({ port: config.port, host: '0.0.0.0' })

if (!adminExists(handle.db)) {
  app.log.info(
    `No admin yet. Set Oratorium up at ${config.public_url}/admin/setup?token=${config.setup_token}`,
  )
}
if (config.dev_login) app.log.warn('DEV_LOGIN=1: anyone can sign in as anyone. Never use this in production.')
