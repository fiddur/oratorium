export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

export const TAG_RE = /^(?=.*\p{L})[\p{L}\p{M}\p{N}_]{1,50}$/u

export const MOST_TAGS = 5

export const MARKDOWN_MAX = 20_000

export const NAME_UNSAFE = String.raw`\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069`

export const RESERVED_IDS = ['new', 'start']

export const moderationModes = ['open', 'first', 'all'] as const

export const notifyModes = ['none', 'held', 'all'] as const

export const providerKinds = ['oidc', 'facebook', 'mastodon', 'dev'] as const

export const commentStatuses = ['visible', 'pending', 'hidden'] as const

export const pushLanguages = ['en', 'sv'] as const

export const roles = ['user', 'admin'] as const

export const mailSecurities = ['tls', 'starttls', 'auto', 'none'] as const

export const MAIL_PORTS = { tls: 465, starttls: 587, auto: 587, none: 25 } as const

export const lineOf = (value: string): string => value.replaceAll(/\p{Cc}/gu, ' ').trim()
