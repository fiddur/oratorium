export interface Edit {
  text: string
  start: number
  end: number
}

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1

export const wrap = (text: string, start: number, end: number, mark: string, filler: string): Edit => {
  const chosen = text.slice(start, end) || filler

  return {
    text: text.slice(0, start) + mark + chosen + mark + text.slice(end),
    start: start + mark.length,
    end: start + mark.length + chosen.length,
  }
}

export const link = (text: string, start: number, end: number): Edit => {
  const chosen = text.slice(start, end) || 'text'
  const from = start + chosen.length + 3

  return {
    text: `${text.slice(0, start)}[${chosen}](https://)${text.slice(end)}`,
    start: from,
    end: from + 8,
  }
}

export const prefixLines = (text: string, start: number, end: number, prefix: string): Edit => {
  const from = lineStart(text, start)
  const block = text.slice(from, end)
  const made = block
    .split('\n')
    .map((line) => prefix + line)
    .join('\n')

  return {
    text: text.slice(0, from) + made + text.slice(end),
    start: from + prefix.length,
    end: from + made.length,
  }
}

export const insert = (text: string, at: number, piece: string): Edit => {
  const before = text.slice(0, at)
  const lead = before === '' || before.endsWith('\n') ? '' : '\n'
  const made = `${lead}${piece}\n`

  return { text: before + made + text.slice(at), start: at + made.length, end: at + made.length }
}

const MAX_SIDE = 2400

const SHRINK_ABOVE = 1_500_000

export const shrink = async (file: File): Promise<Blob> => {
  if (file.type !== 'image/jpeg' || file.size < SHRINK_ABOVE) return file

  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()

    const made = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))

    return made !== null && made.size < file.size ? made : file
  } catch {
    return file
  }
}

export const picturesIn = (list: DataTransfer | null): File[] =>
  [...(list?.files ?? [])].filter((file) => file.type.startsWith('image/'))
