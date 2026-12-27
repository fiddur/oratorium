import { createTransport } from 'nodemailer'

import type { Deps, MailServer } from './deps.ts'

const PATIENCE = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 }

export const transportOf = ({ host, port, security, user, password }: MailServer) => ({
  host,
  port,
  secure: security === 'tls',
  requireTLS: security === 'starttls',
  ignoreTLS: security === 'none',
  ...(user === '' ? {} : { auth: { user, pass: password } }),
  ...PATIENCE,
})

export const sendMail: Deps['send_mail'] = async (server, { to, subject, text }) => {
  await createTransport(transportOf(server)).sendMail({ from: server.from, bcc: to, subject, text })
}
