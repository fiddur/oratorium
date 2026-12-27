import { z } from 'zod'

import {
  lineOf,
  mailSecurities,
  MARKDOWN_MAX,
  moderationModes,
  MOST_TAGS,
  NAME_UNSAFE,
  notifyModes,
  providerKinds,
  pushLanguages,
  RESERVED_IDS,
  roles,
  SLUG_RE,
  TAG_RE,
} from './constants.ts'

const slugSchema = z
  .string()
  .regex(SLUG_RE)
  .refine((value) => !RESERVED_IDS.includes(value))

const STRAY = /[^\P{Cc}\n\t]/gu

const tidy = (value: string): string => value.replaceAll(/\r\n?/g, '\n').replaceAll(STRAY, '')

const edges = (value: string): string => {
  const body = value.trimEnd()
  const first = body.length - body.trimStart().length

  return body.slice(body.lastIndexOf('\n', first) + 1)
}

const markdownSchema = z
  .string()
  .max(MARKDOWN_MAX)
  .transform((value) => edges(tidy(value)))
  .pipe(z.string().min(1))

const lineSchema = (max: number) => z.string().max(max).transform(lineOf)

const originSchema = z
  .url({ protocol: /^https?$/ })
  .max(300)
  .transform((value) => new URL(value).origin)

const ratingSchema = z.number().int().min(1).max(5).nullable()

const pageInputSchema = z.object({
  page_key: lineSchema(400).pipe(z.string().min(1)),
  page_url: z.url({ protocol: /^https?$/ }).max(2000),
  page_title: lineSchema(300).default(''),
})

export type PageInput = z.infer<typeof pageInputSchema>

export const followInputSchema = pageInputSchema.extend({ following: z.boolean() })

export const commentInputSchema = pageInputSchema.extend({
  parent_id: z.string().max(40).nullable().default(null),
  markdown: markdownSchema,
  rating: ratingSchema.default(null),
  share: z.boolean().default(false),
})

export type CommentInput = z.infer<typeof commentInputSchema>

export const commentEditSchema = z.object({ markdown: markdownSchema, rating: ratingSchema.optional() })

export type CommentEdit = z.infer<typeof commentEditSchema>

export const renderInputSchema = z.object({
  markdown: z
    .string()
    .max(MARKDOWN_MAX)
    .transform((value) => edges(tidy(value))),
})

export const profileInputSchema = z.object({
  display_name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/[\p{L}\p{N}]/u)
    .regex(new RegExp(`^[^${NAME_UNSAFE}]*$`, 'u')),
})

export const loginStartSchema = z.object({
  site_id: slugSchema.nullable().default(null),
  setup_token: z.string().max(200).optional(),
  return_url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .optional(),
  connect: z.boolean().default(false),
})

export const loginClaimSchema = z.object({
  ticket: z.string().min(20).max(200),
  code: z.string().min(20).max(200),
})

export const siteInputSchema = z.object({
  id: slugSchema,
  name: z.string().trim().min(1).max(80),
  origins: z.array(originSchema).min(1).max(20),
  moderation: z.enum(moderationModes),
  notify: z.enum(notifyModes),
  ratings: z.boolean().optional(),
  post_tags: z.array(z.string().regex(TAG_RE)).max(MOST_TAGS).optional(),
  post_language: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .nullable()
    .optional(),
  owner_ids: z.array(z.string().max(40)).max(50).default([]),
})

export type SiteInput = z.infer<typeof siteInputSchema>

export const providerInputSchema = z
  .object({
    id: slugSchema,
    kind: z.enum(providerKinds),
    label: z.string().trim().min(1).max(40),
    issuer: z
      .url({ protocol: /^https?$/ })
      .max(300)
      .nullable()
      .default(null),
    client_id: z.string().trim().max(300).default(''),
    client_secret: z.string().max(500).optional(),
    scopes: z.string().trim().max(200).default(''),
    enabled: z.boolean().default(true),
  })
  .refine((value) => value.kind !== 'oidc' || value.issuer !== null, { path: ['issuer'] })
  .refine((value) => value.kind === 'dev' || value.kind === 'mastodon' || value.client_id !== '', {
    path: ['client_id'],
  })

export type ProviderInput = z.infer<typeof providerInputSchema>

export const providerOrderSchema = z.object({ ids: z.array(slugSchema).max(50) })

export const blockInputSchema = z.object({
  note: z.string().trim().max(500).default(''),
  hide_comments: z.boolean().default(false),
})

export type BlockInput = z.infer<typeof blockInputSchema>

const CONTACT_SCHEMA = z.union([
  z.literal(''),
  z.email().max(200),
  z.url({ protocol: /^https?$/, hostname: z.regexes.domain }).max(300),
])

export const operatorSchema = z.object({
  name: z.string().trim().max(80),
  contact: z.string().trim().pipe(CONTACT_SCHEMA),
})

const HOST_RE = /^[a-z0-9_]([a-z0-9_.-]{0,251}[a-z0-9_])?\.?$/i

const MAILBOX_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+$/

export const mailInputSchema = z.object({
  host: z
    .string()
    .trim()
    .pipe(z.union([z.literal(''), z.string().regex(HOST_RE), z.ipv6()])),
  port: z.number().int().min(1).max(65_535),
  security: z.enum(mailSecurities),
  check_certificate: z.boolean().default(true),
  user: z.string().trim().max(300),
  password: z.string().max(500).optional(),
  from_name: lineSchema(80),
  from_address: z
    .string()
    .trim()
    .max(200)
    .pipe(z.union([z.literal(''), z.string().regex(MAILBOX_RE)])),
})

export type MailInput = z.infer<typeof mailInputSchema>

export const roleInputSchema = z.object({ role: z.enum(roles) })

export const pushTicketSchema = z.object({
  site_id: slugSchema.nullable().default(null),
  language: z.enum(pushLanguages).default('en'),
})

const keySchema = (bytes: number) =>
  z
    .string()
    .max(200)
    .regex(/^[\w-]+$/)
    .refine((value) => Math.floor((value.length * 3) / 4) === bytes)

export const pushDeviceSchema = z.object({
  ticket: z.string().min(20).max(200),
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  keys: z.object({ p256dh: keySchema(65), auth: keySchema(16) }),
})

export type PushDeviceInput = z.infer<typeof pushDeviceSchema>

export const pushChoiceSchema = z.object({ replies: z.boolean(), pages: z.boolean(), sites: z.boolean() })
