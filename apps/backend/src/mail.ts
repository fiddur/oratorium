import { createTransport } from 'nodemailer'

import type { Config } from './config.ts'
import type { Deps } from './deps.ts'

export const createMailer = (config: Config): Deps['send_mail'] => {
  if (config.smtp_url === undefined) return undefined

  const transport = createTransport(config.smtp_url)

  return async ({ to, subject, text }) => {
    await transport.sendMail({ from: config.mail_from, bcc: to, subject, text })
  }
}
