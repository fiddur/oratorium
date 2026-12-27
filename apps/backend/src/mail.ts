import { createTransport } from 'nodemailer'

import type { Deps, MailServer } from './deps.ts'

const HURRIED = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 }

export const transportOf = ({ host, port, security, check_certificate, user, password }: MailServer) => ({
  host,
  port,
  secure: security === 'tls',
  requireTLS: security === 'starttls',
  ignoreTLS: security === 'none',
  ...(user === '' ? {} : { auth: { user, pass: password } }),
  ...(check_certificate ? {} : { tls: { rejectUnauthorized: false } }),
})

export const sendMail: Deps['send_mail'] = async (server, { to, subject, text }, options) => {
  const transport = createTransport({ ...transportOf(server), ...(options?.hurry === true ? HURRIED : {}) })
  await transport.sendMail({ from: server.from, bcc: to, subject, text })
}
