import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Deps, Mail } from '../deps.ts'

import { buildApp } from '../app.ts'
import { readConfig } from '../config.ts'
import { createDb } from '../db/client.ts'
import { runMigrations } from '../db/migrate.ts'
import { issueSession, makeAdmin, signInWith } from '../services/accounts.ts'
import { renderMarkdown } from '../services/markdown.ts'
import { sanitiseSvg } from '../services/svg.ts'

export const HOST = 'https://blog.example.org'

export const testDeps = (overrides: Partial<Deps> = {}, env: Record<string, string> = {}) => {
  const handle = createDb({ url: ':memory:' })
  runMigrations(handle)

  const clock = { at: Date.parse('2026-12-22T12:00:00Z') }
  const mails: Mail[] = []
  const deps: Deps = {
    db: handle.db,
    config: readConfig({
      DATA_DIR: mkdtempSync(path.join(tmpdir(), 'oratorium-test-')),
      PUBLIC_URL: 'https://comments.example.org',
      SETUP_TOKEN: 'setup-token',
      ...env,
    }),
    now: () => {
      clock.at += 1000

      return new Date(clock.at)
    },
    fetch: () => Promise.reject(new Error('no network in tests')),
    public_host: () => Promise.resolve(true),
    sandbox: ({ kind, text }) =>
      Promise.resolve({ value: kind === 'markdown' ? renderMarkdown(text) : sanitiseSvg(text), busy: false }),
    send_mail: (_server, mail) => {
      mails.push(mail)

      return Promise.resolve()
    },
    warn: () => undefined,
    wait: () => Promise.resolve(),
    ...overrides,
  }

  return { deps, mails, clock }
}

export const testApp = (overrides: Partial<Deps> = {}, env: Record<string, string> = {}) => {
  const made = testDeps(overrides, env)
  const { deps } = made
  const app = buildApp(deps)

  const person = (
    name: string,
    { admin = false, origin = HOST }: { admin?: boolean; origin?: string } = {},
  ) => {
    const account = signInWith(deps, 'test', {
      subject: name.toLowerCase(),
      name,
      email: `${name.toLowerCase()}@example.org`,
      avatar_url: null,
    })
    if (admin) makeAdmin(deps, account.id)

    const token = issueSession(deps, account.id, origin)

    return { id: account.id, token, headers: { authorization: `Bearer ${token}`, origin } }
  }

  return { ...made, app, person }
}
