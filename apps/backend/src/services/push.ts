import type { PushChoice, PushDevice, PushLanguage } from '@oratorium/shared'
import type { PushDeviceInput } from '@oratorium/shared/schemas'

import { and, asc, eq, isNull, or } from 'drizzle-orm'
import { generateRequestDetails } from 'web-push'

import type { Deps } from '../deps.ts'

import { pushChoice, pushDevice, site } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { createGate } from './pace.ts'

export type DeviceRow = typeof pushDevice.$inferSelect

export interface PushMessage {
  title: string
  body: string
  url: string
  tag: string
}

const KEPT_SECONDS = 3 * 86_400

const WAIT_MS = 10_000

const PAUSES_MS = [2000, 15_000]

const MOST_DEVICES = 10

const SENDS_AT_ONCE = 8

const MOST_WAITING = 2000

const HOME = 'https://github.com/fiddur/oratorium'

const ALL_ON: PushChoice = { replies: true, pages: true, sites: true }

export const choiceOf = ({ db }: Pick<Deps, 'db'>, accountId: string): PushChoice => {
  const row = db.select().from(pushChoice).where(eq(pushChoice.account_id, accountId)).get()

  return row === undefined ? ALL_ON : { replies: row.replies, pages: row.pages, sites: row.sites }
}

export const choose = ({ db }: Pick<Deps, 'db'>, accountId: string, choice: PushChoice): void => {
  db.insert(pushChoice)
    .values({ account_id: accountId, ...choice })
    .onConflictDoUpdate({ target: pushChoice.account_id, set: choice })
    .run()
}

const sameSite = (siteId: string | null) =>
  siteId === null ? isNull(pushDevice.site_id) : eq(pushDevice.site_id, siteId)

export const pushesHere = (
  { db }: Pick<Deps, 'db'>,
  accountId: string,
  siteId: string,
  sessionHash: string,
): boolean =>
  db
    .select({ id: pushDevice.id })
    .from(pushDevice)
    .where(
      and(
        eq(pushDevice.account_id, accountId),
        eq(pushDevice.session_hash, sessionHash),
        or(isNull(pushDevice.site_id), eq(pushDevice.site_id, siteId)),
      ),
    )
    .get() !== undefined

export const devicesOf = ({ db }: Pick<Deps, 'db'>, accountId: string): PushDevice[] =>
  db
    .select({
      id: pushDevice.id,
      site_name: site.name,
      label: pushDevice.label,
      created_at: pushDevice.created_at,
    })
    .from(pushDevice)
    .leftJoin(site, eq(site.id, pushDevice.site_id))
    .where(eq(pushDevice.account_id, accountId))
    .orderBy(asc(pushDevice.created_at))
    .all()

export interface Asked {
  account_id: string
  site_id: string | null
  session_hash: string
  language: PushLanguage
}

const PLACES: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'Mac'],
  [/Linux|CrOS/, 'Linux'],
]

const BROWSERS: [RegExp, string][] = [
  [/Edg/, 'Edge'],
  [/Firefox|FxiOS/, 'Firefox'],
  [/Chrome|CriOS/, 'Chrome'],
  [/Safari/, 'Safari'],
]

const among = (names: [RegExp, string][], agent: string): string | undefined =>
  names.find(([shape]) => shape.test(agent))?.[1]

export const labelOf = (agent: string): string => {
  const browser = among(BROWSERS, agent) ?? 'A browser'
  const place = among(PLACES, agent)

  return place === undefined ? browser : `${browser} on ${place}`
}

export const addDevice = (
  { db, now }: Pick<Deps, 'db' | 'now'>,
  asked: Asked,
  { endpoint, keys }: Pick<PushDeviceInput, 'endpoint' | 'keys'>,
  label: string,
): void => {
  const same = and(eq(pushDevice.account_id, asked.account_id), sameSite(asked.site_id))

  db.transaction((tx) => {
    tx.delete(pushDevice)
      .where(and(same, eq(pushDevice.endpoint, endpoint)))
      .run()
    const others = tx
      .select({ id: pushDevice.id })
      .from(pushDevice)
      .where(same)
      .orderBy(asc(pushDevice.created_at))
      .all()
    for (const old of others.slice(0, Math.max(0, others.length - MOST_DEVICES + 1))) {
      tx.delete(pushDevice).where(eq(pushDevice.id, old.id)).run()
    }
    tx.insert(pushDevice)
      .values({
        id: newId(),
        ...asked,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        label,
        created_at: now().toISOString(),
      })
      .run()
  })
}

export const removeDevice = ({ db }: Pick<Deps, 'db'>, accountId: string, id: string): boolean =>
  db
    .delete(pushDevice)
    .where(and(eq(pushDevice.id, id), eq(pushDevice.account_id, accountId)))
    .run().changes > 0

export const removeHere = (
  { db }: Pick<Deps, 'db'>,
  accountId: string,
  siteId: string,
  sessionHash: string,
): void => {
  db.delete(pushDevice)
    .where(
      and(
        eq(pushDevice.account_id, accountId),
        eq(pushDevice.session_hash, sessionHash),
        or(isNull(pushDevice.site_id), eq(pushDevice.site_id, siteId)),
      ),
    )
    .run()
}

const attempt = async (deps: Deps, device: DeviceRow, message: PushMessage): Promise<number> => {
  const { push_keys, public_url } = deps.config
  const { headers, body } = generateRequestDetails(
    { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
    JSON.stringify(message),
    {
      TTL: KEPT_SECONDS,
      vapidDetails: { subject: public_url.startsWith('https:') ? public_url : HOME, ...push_keys },
    },
  )
  const answered = await deps.fetch(device.endpoint, {
    method: 'POST',
    headers: Object.entries(headers)
      .filter(([name]) => name.toLowerCase() !== 'content-length')
      .map(([name, value]): [string, string] => [name, String(value)]),
    body: new Uint8Array(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(WAIT_MS),
  })
  await answered.body?.cancel()

  return answered.status
}

const worthRetrying = (status: number): boolean => status === 0 || status === 429 || status >= 500

const deliver = async (deps: Deps, device: DeviceRow, message: PushMessage): Promise<void> => {
  const { hostname } = new URL(device.endpoint)
  if (!(await deps.public_host(hostname))) return

  for (const pause of [0, ...PAUSES_MS]) {
    if (pause > 0) await deps.wait(pause)

    const status = await attempt(deps, device, message).catch(() => 0)
    if (status >= 200 && status < 300) return
    if (status === 404 || status === 410) {
      deps.db.delete(pushDevice).where(eq(pushDevice.endpoint, device.endpoint)).run()

      return
    }
    if (!worthRetrying(status)) return deps.warn(`A push notice was refused by ${hostname}: ${status}`)
  }

  deps.warn(`Could not send a push notice through ${hostname}`)
}

const inTurn = createGate(SENDS_AT_ONCE, MOST_WAITING)

export const sendPush = async (deps: Deps, device: DeviceRow, message: PushMessage): Promise<void> => {
  try {
    const done = await inTurn(() => deliver(deps, device, message))
    if (done === 'full') deps.warn('Too many push notices are waiting; one was dropped.')
  } catch (failure) {
    deps.warn(`Could not send a push notice: ${String(failure)}`)
  }
}

export const testPush = async (deps: Deps, accountId: string): Promise<void> => {
  const devices = deps.db.select().from(pushDevice).where(eq(pushDevice.account_id, accountId)).all()
  const each = new Map(devices.map((device) => [device.endpoint, device]))

  await Promise.all(
    [...each.values()].map((device) =>
      sendPush(deps, device, {
        title: 'Oratorium',
        body:
          device.language === 'sv'
            ? 'Så här ser en avisering ut.'
            : 'This is what a notification looks like.',
        url: `${deps.config.public_url}/admin/notifications`,
        tag: 'test',
      }),
    ),
  )
}
