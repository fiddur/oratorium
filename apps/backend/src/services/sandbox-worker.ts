import { parentPort } from 'node:worker_threads'

import { renderMarkdown } from './markdown.ts'
import { sanitiseSvg } from './svg.ts'

const answer = (job: unknown): string | null => {
  if (typeof job !== 'object' || job === null || !('kind' in job) || !('text' in job)) return null
  if (typeof job.text !== 'string') return null

  try {
    if (job.kind === 'markdown') return renderMarkdown(job.text)

    return job.kind === 'svg' ? (sanitiseSvg(job.text) ?? null) : null
  } catch {
    return null
  }
}

parentPort?.on('message', (job: unknown) => parentPort?.postMessage(answer(job)))
parentPort?.postMessage('ready')
