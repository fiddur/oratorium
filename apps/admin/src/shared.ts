import type { Me } from '@oratorium/shared'

import type { Api } from './api.ts'

export interface Shared {
  api: Api
  me: Me
  admin: boolean
  owned: { id: string; name: string }[]
  dev_login: boolean
  waiting: number
  counted: (waiting: number) => void
}

export interface Routed {
  path?: string
  default?: boolean
}

export type Page = Shared & Routed
