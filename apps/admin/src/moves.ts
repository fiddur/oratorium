import type { CommentStatus } from '@oratorium/shared'

import type { Api } from './api.ts'

export interface Move {
  label: string
  to: 'visible' | 'hidden'
  said: string
  main: boolean
}

const APPROVE: Move = {
  label: 'Approve',
  to: 'visible',
  said: 'Approved. The comment is published.',
  main: true,
}

const HIDE: Move = {
  label: 'Hide',
  to: 'hidden',
  said: 'Hidden. Readers no longer see the comment.',
  main: false,
}

const SHOW: Move = {
  label: 'Show again',
  to: 'visible',
  said: 'Shown again. The comment is published.',
  main: false,
}

const MOVES: Record<CommentStatus, Move[]> = {
  pending: [APPROVE, HIDE],
  visible: [HIDE],
  hidden: [SHOW],
}

export const movesFor = (status: CommentStatus): Move[] => MOVES[status]

export const makeMove = (api: Api, id: string, move: Move): Promise<unknown> =>
  api.post(`/api/comments/${encodeURIComponent(id)}/status`, { status: move.to })

export const searchOf = (filter: Record<string, string>): string => {
  const text = new URLSearchParams(Object.entries(filter).filter(([, value]) => value !== '')).toString()

  return text === '' ? '' : `?${text}`
}
