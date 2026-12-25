import { eq, sum } from 'drizzle-orm'
import { existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

import type { Config } from '../config.ts'
import type { Deps } from '../deps.ts'

import { account, image } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { sanitiseSvg } from './svg.ts'

const MAX_SIDE = 1600

const AVATAR_SIDE = 128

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

const looksLikeSvg = (bytes: Buffer, contentType: string): boolean =>
  contentType.startsWith(SVG) ||
  /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(
    bytes.subarray(0, 2000).toString('utf8'),
  )

const make = async (bytes: Buffer, contentType: string): Promise<Made | undefined> => {
  if (looksLikeSvg(bytes, contentType)) {
    const clean = sanitiseSvg(bytes.toString('utf8'))

    return clean === undefined
      ? undefined
      : { bytes: Buffer.from(clean, 'utf8'), content_type: SVG, width: null, height: null }
  }

  try {
    const { data, info } = await sharp(bytes, {
      animated: true,
      failOn: 'error',
      limitInputPixels: 60_000_000,
    })
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true })

    return { bytes: data, content_type: WEBP, width: info.width, height: info.pageHeight ?? info.height }
  } catch {
    return undefined
  }
}

export type Stored = { id: string } | { error: 'unsupported' | 'quota' }

export const storeImage = async (
  { db, config, now }: Deps,
  accountId: string,
  bytes: Buffer,
  contentType: string,
): Promise<Stored> => {
  const made = await make(bytes, contentType)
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

export const storeAvatar = async (deps: Deps, accountId: string, url: string): Promise<void> => {
  try {
    if (!url.startsWith('https://')) return

    const answered = await deps.fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!answered.ok) return

    const bytes = Buffer.from(await answered.arrayBuffer())
    if (bytes.length > 5_000_000) return

    mkdirSync(avatarDir(deps.config), { recursive: true })
    await sharp(bytes, { failOn: 'error' })
      .rotate()
      .resize({ width: AVATAR_SIDE, height: AVATAR_SIDE, fit: 'cover' })
      .webp({ quality: 80 })
      .toFile(avatarFile(deps.config, accountId))

    deps.db
      .update(account)
      .set({ avatar_at: deps.now().toISOString() })
      .where(eq(account.id, accountId))
      .run()
  } catch (failure) {
    deps.warn(`Could not store the picture for ${accountId}: ${String(failure)}`)
  }
}
