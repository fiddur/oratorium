import { and, eq, inArray, sql, sum } from 'drizzle-orm'
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { Config } from '../config.ts'
import type { Deps } from '../deps.ts'

import { account, image } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { createGate } from './pace.ts'
import { kindOf } from './picture-bytes.ts'

const CONVERT_MS = 15_000

const MAX_RELEASED = 40

const SVG = 'image/svg+xml'

const WEBP = 'image/webp'

export const MAX_UPLOAD_BYTES = 12_000_000

export const imageDir = (config: Config): string => path.join(config.data_dir, 'images')

export const avatarDir = (config: Config): string => path.join(config.data_dir, 'avatars')

const fileOf = (config: Config, id: string, contentType: string): string =>
  path.join(imageDir(config), `${id}.${contentType === SVG ? 'svg' : 'webp'}`)

interface Made {
  bytes: Buffer
  content_type: string
  width: number | null
  height: number | null
}

const MAX_SVG_BYTES = 300_000

const looksLikeSvg = (bytes: Buffer, contentType: string): boolean =>
  contentType.startsWith(SVG) || /<svg[\s>]/i.test(bytes.subarray(0, 2000).toString('latin1'))

const drawn = async (
  sandbox: Deps['sandbox'],
  accountId: string,
  bytes: Buffer,
): Promise<Made | 'rate' | undefined> => {
  if (bytes.length > MAX_SVG_BYTES) return undefined

  const clean = await sandbox({ kind: 'svg', text: bytes.toString('utf8'), account_id: accountId })
  if (clean.busy) return 'rate'

  return clean.value === undefined
    ? undefined
    : { bytes: Buffer.from(clean.value, 'utf8'), content_type: SVG, width: null, height: null }
}

const CHILD = new URL('./picture-child.ts', import.meta.url)

const oneAtATime = createGate(1, 20)

const converting = new Set<string>()

interface Converted {
  bytes: Buffer
  width: number
  height: number
}

const convertedOf = (message: unknown): Converted | undefined => {
  if (typeof message !== 'object' || message === null) return undefined
  if (!('bytes' in message) || !('width' in message) || !('height' in message)) return undefined
  if (!Buffer.isBuffer(message.bytes)) return undefined

  return typeof message.width === 'number' && typeof message.height === 'number'
    ? { bytes: message.bytes, width: message.width, height: message.height }
    : undefined
}

const inChild = (bytes: Buffer, avatar: boolean): Promise<Converted | undefined> =>
  new Promise((resolve) => {
    const child = fork(CHILD, {
      serialization: 'advanced',
      execArgv: ['--max-old-space-size=256'],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), CONVERT_MS)
    const settle = (answer: Converted | undefined): void => {
      clearTimeout(timer)
      resolve(answer)
    }

    child.once('message', (message: unknown) => settle(convertedOf(message)))
    child.once('error', () => {
      child.kill('SIGKILL')
      settle(undefined)
    })
    child.once('close', () => settle(undefined))
    child.send({ bytes, avatar }, () => undefined)
  })

const pictured = async (accountId: string, bytes: Buffer): Promise<Made | 'rate' | undefined> => {
  if (converting.has(accountId)) return 'rate'

  converting.add(accountId)
  try {
    const made = await oneAtATime(() => inChild(bytes, false))
    if (made === 'full') return 'rate'

    return made === undefined
      ? undefined
      : { bytes: made.bytes, content_type: WEBP, width: made.width, height: made.height }
  } finally {
    converting.delete(accountId)
  }
}

export type Stored = { id: string } | { error: 'unsupported' | 'quota' | 'rate' }

export const storeImage = async (
  { db, config, now, sandbox }: Deps,
  accountId: string,
  bytes: Buffer,
  contentType: string,
): Promise<Stored> => {
  const made = await (kindOf(bytes) === undefined
    ? looksLikeSvg(bytes, contentType)
      ? drawn(sandbox, accountId, bytes)
      : undefined
    : pictured(accountId, bytes))
  if (made === 'rate') return { error: 'rate' }
  if (made === undefined) return { error: 'unsupported' }

  const used = Number(
    db
      .select({ total: sum(image.bytes) })
      .from(image)
      .where(eq(image.account_id, accountId))
      .get()?.total ?? 0,
  )
  if (used + made.bytes.length > config.image_quota_bytes) return { error: 'quota' }

  const id = newId()
  mkdirSync(imageDir(config), { recursive: true })
  await writeFile(fileOf(config, id, made.content_type), made.bytes)

  db.insert(image)
    .values({
      id,
      account_id: accountId,
      content_type: made.content_type,
      bytes: made.bytes.length,
      width: made.width,
      height: made.height,
      created_at: now().toISOString(),
    })
    .run()

  return { id }
}

export const imageFile = (
  { db, config }: Deps,
  id: string,
): { file: string; content_type: string } | undefined => {
  const found = db.select().from(image).where(eq(image.id, id)).get()
  if (found === undefined) return undefined

  const file = fileOf(config, found.id, found.content_type)

  return existsSync(file) ? { file, content_type: found.content_type } : undefined
}

export const avatarFile = (config: Config, accountId: string): string =>
  path.join(avatarDir(config), `${accountId}.webp`)

const MAX_AVATAR_BYTES = 5_000_000

const limited = async (body: Response['body']): Promise<Buffer | undefined> => {
  if (body === null) return undefined

  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of body) {
    total += chunk.length
    if (total > MAX_AVATAR_BYTES) return undefined
    chunks.push(chunk)
  }

  return Buffer.concat(chunks)
}

const fetchPicture = async (deps: Deps, url: string, hops: number): Promise<Buffer | undefined> => {
  const target = URL.parse(url)
  if (target?.protocol !== 'https:' || !(await deps.public_host(target.hostname))) return undefined

  const answered = await deps.fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
  const next = answered.headers.get('location')
  if (answered.status >= 300 && answered.status < 400 && next !== null) {
    return hops === 0 ? undefined : fetchPicture(deps, new URL(next, target).href, hops - 1)
  }
  if (!answered.ok || Number(answered.headers.get('content-length') ?? 0) > MAX_AVATAR_BYTES) return undefined

  return limited(answered.body)
}

export const storeAvatar = async (deps: Deps, accountId: string, url: string): Promise<void> => {
  try {
    const bytes = await fetchPicture(deps, url, 3)

    if (bytes === undefined || kindOf(bytes) === undefined) return

    mkdirSync(avatarDir(deps.config), { recursive: true })
    const made = await oneAtATime(() => inChild(bytes, true))
    if (made === 'full' || made === undefined) return

    await writeFile(avatarFile(deps.config, accountId), made.bytes)

    deps.db
      .update(account)
      .set({ avatar_at: deps.now().toISOString() })
      .where(eq(account.id, accountId))
      .run()
  } catch (failure) {
    deps.warn(`Could not store the picture for ${accountId}: ${String(failure)}`)
  }
}

const mentioned = (markdown: string[]): string[] => [
  ...new Set(
    markdown.flatMap((text) =>
      [...text.matchAll(/\/api\/images\/([a-z0-9]+)/g)].map((found) => found[1] ?? ''),
    ),
  ),
]

export const releaseImages = (
  { db, config }: Pick<Deps, 'db' | 'config'>,
  accountId: string,
  markdown: string[],
): void => {
  const ids = mentioned(markdown).slice(0, MAX_RELEASED)
  if (ids.length === 0) return

  const unused = db
    .select()
    .from(image)
    .where(
      and(
        eq(image.account_id, accountId),
        inArray(image.id, ids),
        sql`not exists (select 1 from comment_version v where instr(v.markdown, '/api/images/' || ${image.id}) > 0)`,
      ),
    )
    .all()

  for (const found of unused) {
    db.delete(image).where(eq(image.id, found.id)).run()
    rmSync(fileOf(config, found.id, found.content_type), { force: true })
  }
}
