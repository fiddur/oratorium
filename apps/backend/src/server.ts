import path from 'node:path'

import { buildApp } from './app.ts'
import { readConfig } from './config.ts'
import { createDb } from './db/client.ts'
import { runMigrations } from './db/migrate.ts'
import { createMailer } from './mail.ts'
import { adminExists } from './services/accounts.ts'
import { isPublicHost } from './services/net.ts'
import { createSandbox } from './services/sandbox.ts'

const config = readConfig(process.env)
const handle = createDb({ url: path.join(config.data_dir, 'oratorium.sqlite') })
runMigrations(handle)

const sandbox = createSandbox()

const app = buildApp(
  {
    db: handle.db,
    config,
    now: () => new Date(),
    fetch,
    public_host: isPublicHost,
    sandbox: sandbox.run,
    send_mail: createMailer(config),
    warn: (message) => app.log.warn(message),
  },
  { logger: true },
)

const stop = async () => {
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
