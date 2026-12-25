import type { Comment, Thread } from '@oratorium/shared'

import { createContext } from 'preact'
import { useContext } from 'preact/hooks'

import type { Api } from './api.ts'
import type { Strings } from './strings.ts'

export interface PageInfo {
  site: string
  key: string
  url: string
  title: string
}

export interface Shared {
  api: Api
  t: Strings
  lang: string
  page: PageInfo
  thread: Thread
  reload: () => Promise<void>
  signIn: (provider: string, connect?: boolean) => void
  signOut: () => void
  signing: 'idle' | 'waiting' | 'blocked' | 'failed'
  openHistory: (comment: Comment) => void
}

export const Ctx = createContext<Shared | undefined>(undefined)

export const useShared = (): Shared => {
  const shared = useContext(Ctx)
  if (shared === undefined) throw new Error('Oratorium context is missing')

  return shared
}
