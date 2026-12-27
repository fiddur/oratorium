import type {
  commentStatuses,
  mailSecurities,
  moderationModes,
  notifyModes,
  providerKinds,
  pushLanguages,
  roles,
} from './constants.ts'

export type PushLanguage = (typeof pushLanguages)[number]

export type ModerationMode = (typeof moderationModes)[number]

export type NotifyMode = (typeof notifyModes)[number]

export type ProviderKind = (typeof providerKinds)[number]

export type MailSecurity = (typeof mailSecurities)[number]

export type CommentStatus = (typeof commentStatuses)[number]

export type Role = (typeof roles)[number]

export type Tombstone = 'removed' | 'hidden' | 'held'

export interface Fediverse {
  handle: string
  url: string
}

export interface Author {
  id: string
  name: string
  url: string | null
  avatar_url: string | null
  owner: boolean
}

export interface Comment {
  id: string
  parent_id: string | null
  author: Author | null
  html: string
  markdown: string | null
  status: CommentStatus
  rating: number | null
  fediverse_url: string | null
  tombstone: Tombstone | null
  created_at: string
  edited_at: string | null
  version_count: number
  mine: boolean
}

export interface Me {
  id: string
  name: string
  avatar_url: string | null
  role: Role
  blocked: boolean
  fediverse: Fediverse | null
}

export interface PublicProvider {
  id: string
  kind: ProviderKind
  label: string
}

export interface RatingSummary {
  count: number
  average: number
}

export interface Follow {
  following: boolean
  push_here: boolean
}

export interface PushChoice {
  replies: boolean
  pages: boolean
  sites: boolean
}

export interface PushDevice {
  id: string
  site_name: string | null
  label: string
  created_at: string
}

export interface FollowedPage {
  id: string
  title: string
  url: string
  site_name: string
}

export interface PushOverview {
  choice: PushChoice
  owns_site: boolean
  devices: PushDevice[]
  follows: FollowedPage[]
}

export interface Thread {
  site: { id: string; name: string }
  ratings: boolean
  rating_summary: RatingSummary | null
  me: Me | null
  can_moderate: boolean
  follow: Follow | null
  providers: PublicProvider[]
  comments: Comment[]
  source_url: string
}

export interface DiffPart {
  op: 'same' | 'added' | 'removed'
  text: string
}

export interface VersionInfo {
  id: string
  created_at: string
  rating: number | null
}

export interface Version extends VersionInfo {
  html: string
  diff: DiffPart[]
}

export interface Session {
  token: string
  me: Me
}

export interface Owner {
  id: string
  name: string
  email: string | null
}

export interface Site {
  id: string
  name: string
  origins: string[]
  moderation: ModerationMode
  notify: NotifyMode
  ratings: boolean
  post_tags: string[]
  post_language: string | null
  owners: Owner[]
  comment_count: number
  pending_count: number
}

export interface Provider {
  id: string
  kind: ProviderKind
  label: string
  issuer: string | null
  client_id: string
  has_secret: boolean
  scopes: string
  enabled: boolean
  redirect_uri: string
}

export interface Person {
  id: string
  name: string
  email: string | null
  avatar_url: string | null
  role: Role
  providers: string[]
  comment_count: number
  blocked_at: string | null
  blocked_note: string | null
  created_at: string
  last_seen_at: string | null
  owner_of: string[]
}

export interface ModerationComment {
  id: string
  site: { id: string; name: string }
  page: { url: string; title: string }
  parent_id: string | null
  author: { id: string; name: string; avatar_url: string | null; blocked: boolean; email: string | null }
  html: string
  excerpt: string
  rating: number | null
  status: CommentStatus
  removed: boolean
  created_at: string
  edited_at: string | null
  version_count: number
}

export interface ModerationList {
  comments: ModerationComment[]
  sites: { id: string; name: string }[]
  pending_count: number
}

export interface AdminMe {
  me: Me | null
  owner_of: { id: string; name: string }[]
  setup_open: boolean
  dev_login: boolean
  providers: PublicProvider[]
}

export interface Operator {
  name: string
  contact: string
}

export interface MailSettings {
  host: string
  port: number
  security: MailSecurity
  check_certificate: boolean
  user: string
  has_password: boolean
  from_name: string
  from_address: string
  usual_from: { name: string; address: string }
}

export interface MailTest {
  sent_to: string | null
  problem: string | null
}

export interface ServerInfo {
  public_url: string
  build: string
  image_count: number
  image_bytes: number
  database_bytes: number
  source_url: string
}

export {
  commentStatuses,
  MAIL_PORTS,
  mailSecurities,
  MARKDOWN_MAX,
  moderationModes,
  MOST_TAGS,
  lineOf,
  NAME_UNSAFE,
  notifyModes,
  providerKinds,
  pushLanguages,
  RESERVED_IDS,
  roles,
  SLUG_RE,
  TAG_RE,
} from './constants.ts'
