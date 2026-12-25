import { writeFileSync } from 'node:fs'
import sharp from 'sharp'

import { kindOf, leanPng } from './picture-bytes.ts'

const MAX_SIDE = 1600

const AVATAR_SIDE = 128

const MAX_PIXELS = 50_000_000

const MAX_AVIF_PIXELS = 16_000_000

const MAX_ANIMATED_PIXELS = 12_000_000

const CONVERT_SECONDS = 8

sharp.cache(false)
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({
  operation: [
    'VipsForeignLoadJpeg',
    'VipsForeignLoadPng',
    'VipsForeignLoadWebp',
    'VipsForeignLoadNsgif',
    'VipsForeignLoadHeif',
  ],
})

const goFirstWhenMemoryRunsOut = (): void => {
  try {
    writeFileSync('/proc/self/oom_score_adj', '1000')
  } catch {
    process.exitCode = 0
  }
}

interface Converted {
  bytes: Buffer
  width: number
  height: number
}

const convert = async (avatar: boolean, given: Buffer): Promise<Converted | undefined> => {
  const kind = kindOf(given)
  const bytes = kind === 'png' ? leanPng(given) : given
  if (kind === undefined || bytes === undefined) return undefined

  const seen = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata()
  const frames = seen.pages ?? 1
  const pixels = seen.width * seen.height
  if (seen.format !== kind || pixels > (kind === 'heif' ? MAX_AVIF_PIXELS : MAX_PIXELS)) return undefined

  const animated = !avatar && frames > 1 && pixels * frames <= MAX_ANIMATED_PIXELS
  const source = sharp(bytes, { animated, failOn: 'error', limitInputPixels: MAX_PIXELS }).rotate()
  const sized = avatar
    ? source.resize({ width: AVATAR_SIDE, height: AVATAR_SIDE, fit: 'cover' }).webp({ quality: 80 })
    : source
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
  const { data, info } = await sized
    .timeout({ seconds: CONVERT_SECONDS })
    .toBuffer({ resolveWithObject: true })

  return { bytes: data, width: info.width, height: info.pageHeight ?? info.height }
}

const answer = async (job: unknown): Promise<Converted | undefined> => {
  if (typeof job !== 'object' || job === null || !('bytes' in job) || !('avatar' in job)) return undefined
  if (!Buffer.isBuffer(job.bytes)) return undefined

  try {
    return await convert(job.avatar === true, job.bytes)
  } catch {
    return undefined
  }
}

goFirstWhenMemoryRunsOut()

process.once('disconnect', () => process.exit(0))

process.once('message', (job: unknown) => {
  void answer(job).then((made) => {
    process.send?.(made ?? null, undefined, undefined, () => process.exit(0))
  })
})
