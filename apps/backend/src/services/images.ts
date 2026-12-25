import { and, eq, inArray, sql, sum } from 'drizzle-orm'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

import type { Config } from '../config.ts'
import type { Deps } from '../deps.ts'

import { account, image } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { createGate } from './pace.ts'

const MAX_SIDE = 1600

const AVATAR_SIDE = 128

const MAX_PIXELS = 60_000_000

const CONVERT_SECONDS = 8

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

const RASTER = new Set(['jpeg', 'png', 'webp', 'gif', 'heif'])

const oneAtATime = createGate(2, 20)

const isRaster = async (bytes: Buffer): Promise<boolean> => {
  try {
    return RASTER.has((await sharp(bytes).metadata()).format)
  } catch {
    return false
  }
}

const pictured = async (bytes: Buffer): Promise<Made | 'rate' | undefined> => {
  if (!(await isRaster(bytes))) return undefined

  try {
    const made = await oneAtATime(() =>
      sharp(bytes, { animated: true, failOn: 'error', limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .timeout({ seconds: CONVERT_SECONDS })
        .toBuffer({ resolveWithObject: true }),
    )
    if (made === undefined) return 'rate'

    const { data, info } = made

    return { bytes: data, content_type: WEBP, width: info.width, height: info.pageHeight ?? info.height }
  } catch {
    return undefined
  }
}

export type Stored = { id: string } | { error: 'unsupported' | 'quota' | 'rate' }

export const storeImage = async (
  { db, config, now, sandbox }: Deps,
  accountId: string,
  bytes: Buffer,
  contentType: string,
): Promise<Stored> => {
  const made = looksLikeSvg(bytes, contentType)
    ? await drawn(sandbox, accountId, bytes)
    : await pictured(bytes)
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

    if (bytes === undefined || !(await isRaster(bytes))) return

    mkdirSync(avatarDir(deps.config), { recursive: true })
    const stored = await oneAtATime(() =>
      sharp(bytes, { failOn: 'error', limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: AVATAR_SIDE, height: AVATAR_SIDE, fit: 'cover' })
        .webp({ quality: 80 })
        .timeout({ seconds: CONVERT_SECONDS })
        .toFile(avatarFile(deps.config, accountId)),
    )
    if (stored === undefined) return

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
  const ids = mentioned(markdown)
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
