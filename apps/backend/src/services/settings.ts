import type { MailSettings, Operator } from '@oratorium/shared'
import type { MailInput } from '@oratorium/shared/schemas'

import { MAIL_PORTS, mailSecurities } from '@oratorium/shared'

import type { Deps, MailServer } from '../deps.ts'

import { setting } from '../db/schema.ts'

type Needs = Pick<Deps, 'db' | 'config'>

const keptIn = ({ db }: Pick<Deps, 'db'>): Map<string, string> =>
  new Map(
    db
      .select()
      .from(setting)
      .all()
      .map((row) => [row.key, row.value]),
  )

const keep = ({ db }: Pick<Deps, 'db'>, values: Record<string, string>): void => {
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(values)) {
      tx.insert(setting)
        .values({ key, value })
        .onConflictDoUpdate({ target: setting.key, set: { value } })
        .run()
    }
  })
}

export const operatorOf = (deps: Pick<Deps, 'db'>): Operator => {
  const kept = keptIn(deps)

  return { name: kept.get('operator_name') ?? '', contact: kept.get('operator_contact') ?? '' }
}

export const setOperator = (deps: Pick<Deps, 'db'>, { name, contact }: Operator): void =>
  keep(deps, { operator_name: name, operator_contact: contact })

type KeptMail = Required<MailInput>

const keptMail = (deps: Pick<Deps, 'db'>): KeptMail | undefined => {
  const kept = keptIn(deps)
  const host = kept.get('smtp_host')
  if (host === undefined) return undefined

  const security = mailSecurities.find((known) => known === kept.get('smtp_security')) ?? 'starttls'

  return {
    host,
    port: Number(kept.get('smtp_port') ?? MAIL_PORTS[security]),
    security,
    check_certificate: kept.get('smtp_check_certificate') !== 'no',
    user: kept.get('smtp_user') ?? '',
    password: kept.get('smtp_password') ?? '',
    from_name: kept.get('mail_from_name') ?? '',
    from_address: kept.get('mail_from_address') ?? '',
  }
}

export const keepMail = (deps: Pick<Deps, 'db'>, mail: KeptMail): void =>
  keep(deps, {
    smtp_host: mail.host,
    smtp_port: String(mail.port),
    smtp_security: mail.security,
    smtp_check_certificate: mail.check_certificate ? 'yes' : 'no',
    smtp_user: mail.user,
    smtp_password: mail.password,
    mail_from_name: mail.from_name,
    mail_from_address: mail.from_address,
  })

export const mailDecided = (deps: Pick<Deps, 'db'>): boolean => keptMail(deps) !== undefined

const usualFrom = ({ config }: Pick<Deps, 'config'>): MailServer['from'] => ({
  name: 'Oratorium',
  address: `no-reply@${new URL(config.public_url).hostname}`,
})

const UNSET: KeptMail = {
  host: '',
  port: MAIL_PORTS.starttls,
  security: 'starttls',
  check_certificate: true,
  user: '',
  password: '',
  from_name: '',
  from_address: '',
}

export const mailOf = (deps: Needs): MailSettings => {
  const { password, ...shown } = keptMail(deps) ?? UNSET

  return { ...shown, has_password: password !== '', usual_from: usualFrom(deps) }
}

export const mailServerOf = (deps: Needs): MailServer | undefined => {
  const kept = keptMail(deps)
  if (kept === undefined || kept.host === '') return undefined

  const { from_name, from_address, ...server } = kept
  const usual = usualFrom(deps)

  return {
    ...server,
    from: { name: from_name || usual.name, address: from_address || usual.address },
  }
}

export const setMail = (deps: Needs, input: MailInput): MailSettings | { error: 'user' | 'password' } => {
  if (input.host !== '' && input.user === '' && input.password) return { error: 'user' }

  const known = keptMail(deps)
  const user = input.host === '' ? '' : input.user
  const same_host = known?.host.toLowerCase() === input.host.toLowerCase()
  const password = user === '' ? '' : input.password || (same_host ? (known?.password ?? '') : '')
  if (user !== '' && password === '') return { error: 'password' }

  keepMail(deps, { ...input, user, password })

  return mailOf(deps)
}
