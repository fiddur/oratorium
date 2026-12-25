export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

export const MARKDOWN_MAX = 20_000

export const moderationModes = ['open', 'first', 'all'] as const

export const notifyModes = ['none', 'held', 'all'] as const

export const providerKinds = ['oidc', 'facebook', 'dev'] as const

export const commentStatuses = ['visible', 'pending', 'hidden'] as const

export const roles = ['user', 'admin'] as const
