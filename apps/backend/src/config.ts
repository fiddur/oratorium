import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface Config {
  port: number
  data_dir: string
  public_url: string
  origin: string
  setup_token: string
  source_url: string
  embed_dist: string
  admin_dist: string
  dev_login: boolean
  dev_fediverse: string | undefined
  smtp_url: string | undefined
  mail_from: string
  session_ttl_seconds: number
  image_quota_bytes: number
}

type Env = Record<string, string | undefined>

const stored = (dir: string, name: string): string => {
  const file = path.join(dir, name)
  if (existsSync(file)) return readFileSync(file, 'utf8').trim()

  const made = randomBytes(32).toString('base64url')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(file, `${made}\n`, { mode: 0o600 })

  return made
}

const present = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value.trim()

const HOME = 'https://github.com/fiddur/oratorium'

const sourceOf = (given: string | undefined): string =>
  given !== undefined && /^https?:\/\//i.test(given) ? given : HOME

export const readConfig = (env: Env): Config => {
  const data_dir = path.resolve(env.DATA_DIR ?? './data')
  const public_url = (present(env.PUBLIC_URL) ?? 'http://localhost:3000').replace(/\/+$/, '')
  const apps = path.join(import.meta.dirname, '..', '..')

  return {
    port: Number(env.PORT ?? 3000),
    data_dir,
    public_url,
    origin: new URL(public_url).origin,
    setup_token: present(env.SETUP_TOKEN) ?? stored(data_dir, 'setup-token'),
    source_url: sourceOf(present(env.SOURCE_URL)),
    embed_dist: path.resolve(env.EMBED_DIST ?? path.join(apps, 'embed', 'dist')),
    admin_dist: path.resolve(env.ADMIN_DIST ?? path.join(apps, 'admin', 'dist')),
    dev_login: env.DEV_LOGIN === '1',
    dev_fediverse: env.DEV_LOGIN === '1' ? present(env.DEV_FEDIVERSE)?.replace(/\/+$/, '') : undefined,
    smtp_url: present(env.SMTP_URL),
    mail_from: present(env.MAIL_FROM) ?? `Oratorium <no-reply@${new URL(public_url).hostname}>`,
    session_ttl_seconds: 60 * 60 * 24 * 90,
    image_quota_bytes: Number(env.IMAGE_QUOTA_MB ?? 100) * 1_000_000,
  }
}
