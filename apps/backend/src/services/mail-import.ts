import type { MailSecurity } from '@oratorium/shared'

import { mailInputSchema } from '@oratorium/shared/schemas'
import parseAddresses from 'nodemailer/lib/addressparser'
import { parseConnectionUrl } from 'nodemailer/lib/shared'

import type { Deps } from '../deps.ts'

import { keepMail, mailDecided } from './settings.ts'

type Needs = Pick<Deps, 'db' | 'warn'> & { tell: (message: string) => void }

const UNDERSTOOD = ['host', 'port', 'secure', 'auth', 'requireTLS', 'ignoreTLS']

const LOST =
  'SMTP_URL is no longer read, and it could not be copied. Set email up under Settings in the admin.'

const serverIn = (address: string) => {
  try {
    return parseConnectionUrl(address)
  } catch {
    return undefined
  }
}

type Given = NonNullable<ReturnType<typeof serverIn>>

const securityOf = ({ secure, requireTLS, ignoreTLS }: Given): MailSecurity => {
  if (secure === true) return 'tls'
  if (requireTLS === true) return 'starttls'

  return ignoreTLS === true ? 'none' : 'auto'
}

const SCHEMA = mailInputSchema.required()

const readServer = (address: string) => {
  const given = /^smtps?:/i.test(address) ? serverIn(address) : undefined
  if (given === undefined) return undefined

  const { host = '', port = given.secure === true ? 465 : 587, auth } = given
  const server = {
    host,
    port,
    security: securityOf(given),
    user: auth?.user ?? '',
    password: auth?.pass ?? '',
  }

  return { server, dropped: Object.keys(given).filter((name) => !UNDERSTOOD.includes(name)) }
}

const readSender = (from: string) => {
  const [sender] = parseAddresses(from, { flatten: true })

  return { from_name: sender?.name ?? '', from_address: sender?.address || from.trim() }
}

export const importMail = (deps: Needs, env: Record<string, string | undefined>): void => {
  const address = env.SMTP_URL?.trim() ?? ''
  if (address === '' || mailDecided(deps)) return

  const given = readServer(address)
  const whole = SCHEMA.safeParse({ ...given?.server, ...readSender(env.MAIL_FROM ?? '') })
  const read = whole.success ? whole : SCHEMA.safeParse({ ...given?.server, from_name: '', from_address: '' })
  if (given === undefined || !read.success || read.data.host === '') return deps.warn(LOST)

  keepMail(deps, read.data)
  deps.tell(
    'Copied SMTP_URL and MAIL_FROM into Settings in the admin. They are no longer read and can be removed.',
  )
  if (!whole.success) deps.warn('MAIL_FROM could not be read, so the usual sender is used. Check Settings.')
  if (given.dropped.length > 0) {
    deps.warn(
      `SMTP_URL had options that Settings does not have: ${given.dropped.join(', ')}. Send a test there.`,
    )
  }
}
