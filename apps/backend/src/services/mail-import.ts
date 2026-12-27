import type { MailSecurity } from '@oratorium/shared'

import { mailInputSchema } from '@oratorium/shared/schemas'
import parseAddresses from 'nodemailer/lib/addressparser'
import { parseConnectionUrl } from 'nodemailer/lib/shared'
import wellKnown from 'nodemailer/lib/well-known'

import type { Deps } from '../deps.ts'

import { keepMail, mailDecided } from './settings.ts'

type Needs = Pick<Deps, 'db' | 'warn'> & { tell: (message: string) => void }

const UNDERSTOOD = ['host', 'port', 'secure', 'auth', 'requireTLS', 'ignoreTLS', 'tls', 'service']

const LOST =
  'SMTP_URL is no longer read, and it could not be copied. Set email up under Settings in the admin.'

const MOST_NAME = 80

const serverIn = (address: string) => {
  try {
    const given = parseConnectionUrl(address)
    const service = given.service === undefined ? false : wellKnown(String(given.service))

    return { ...given, ...(service === false ? {} : service), known: service !== false }
  } catch {
    return undefined
  }
}

type Given = NonNullable<ReturnType<typeof serverIn>>

const securityOf = ({ secure, requireTLS, ignoreTLS }: Given): MailSecurity => {
  if (secure) return 'tls'
  if (requireTLS) return 'starttls'

  return ignoreTLS ? 'none' : 'auto'
}

const droppedFrom = (address: string, { known, tls }: Given): string[] => [
  ...Object.keys(parseConnectionUrl(address)).filter(
    (name) => !UNDERSTOOD.includes(name) || (name === 'service' && !known),
  ),
  ...Object.keys(tls ?? {})
    .filter((name) => name !== 'rejectUnauthorized')
    .map((name) => `tls.${name}`),
]

const SCHEMA = mailInputSchema.required()

const readServer = (address: string) => {
  const given = /^smtps?:/i.test(address) ? serverIn(address) : undefined
  if (given === undefined) return undefined

  const { host = '', port = given.secure ? 465 : 587, auth, tls } = given
  const server = {
    host,
    port: Number(port),
    security: securityOf(given),
    check_certificate: tls?.rejectUnauthorized !== false,
    user: auth?.user ?? '',
    password: auth?.pass ?? '',
  }

  return { server, dropped: droppedFrom(address, given) }
}

const readSender = (from: string) => {
  const [sender] = parseAddresses(from, { flatten: true })

  return { from_name: (sender?.name ?? '').slice(0, MOST_NAME), from_address: sender?.address || from.trim() }
}

const report = ({ tell, warn }: Needs, dropped: string[], sender_read: boolean): void => {
  const whole = dropped.length === 0 && sender_read
  tell(
    `Copied SMTP_URL and MAIL_FROM into Settings in the admin. They are no longer read${whole ? ' and can be removed' : ''}.`,
  )
  if (!sender_read) warn('MAIL_FROM could not be read, so the usual sender is used. Check Settings.')
  if (dropped.length > 0) {
    warn(
      `Settings has no place for these options in SMTP_URL, and they no longer count: ${dropped.join(', ')}. Send a test there before you remove it.`,
    )
  }
}

export const importMail = (deps: Needs, env: Record<string, string | undefined>): void => {
  const address = env.SMTP_URL?.trim() ?? ''
  if (address === '' || mailDecided(deps)) return

  const given = readServer(address)
  const whole = SCHEMA.safeParse({ ...given?.server, ...readSender(env.MAIL_FROM ?? '') })
  const read = whole.success ? whole : SCHEMA.safeParse({ ...given?.server, from_name: '', from_address: '' })
  if (given === undefined || !read.success || read.data.host === '') return deps.warn(LOST)

  keepMail(deps, read.data)
  report(deps, given.dropped, whole.success)
}
