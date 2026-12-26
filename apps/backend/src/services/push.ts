import type { PushChoice, PushDevice, PushLanguage } from '@oratorium/shared'
import type { PushDeviceInput } from '@oratorium/shared/schemas'

import { and, asc, eq, isNotNull, isNull, ne, not, or, sql } from 'drizzle-orm'
import { encrypt, generateRequestDetails } from 'web-push'

import type { Deps } from '../deps.ts'

import { pushChoice, pushDevice, site } from '../db/schema.ts'
import { newId } from '../tokens.ts'
import { createLanes } from './pace.ts'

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

const GIVE_UP_AFTER = 5

const GIVE_UP_AFTER_MS = 3 * 86_400_000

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

export const usableKeys = ({ p256dh, auth }: PushDeviceInput['keys']): boolean => {
  try {
    encrypt(p256dh, auth, 'x', 'aes128gcm')

    return true
  } catch {
    return false
  }
}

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
      .where(and(eq(pushDevice.endpoint, endpoint), or(same, ne(pushDevice.account_id, asked.account_id))))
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

const LONGEST_MESSAGE = 3500

const fits = (message: PushMessage): boolean => Buffer.byteLength(JSON.stringify(message)) <= LONGEST_MESSAGE

const fitted = (message: PushMessage): PushMessage => {
  if (fits(message)) return message

  const short = { ...message, body: '' }

  return fits(short) ? short : { ...short, url: new URL(message.url).origin }
}

const requestFor = ({ config }: Pick<Deps, 'config'>, device: DeviceRow, message: PushMessage) => {
  const { push_keys, public_url } = config
  const { headers, body } = generateRequestDetails(
    { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
    JSON.stringify(fitted(message)),
    {
      TTL: KEPT_SECONDS,
      vapidDetails: { subject: public_url.startsWith('https:') ? public_url : HOME, ...push_keys },
    },
  )

  return {
    method: 'POST',
    headers: Object.entries(headers)
      .filter(([name]) => name.toLowerCase() !== 'content-length')
      .map(([name, value]): [string, string] => [name, String(value)]),
    body: new Uint8Array(body),
  }
}

const attempt = async (deps: Deps, device: DeviceRow, message: PushMessage): Promise<number> => {
  const request = requestFor(deps, device, message)
  try {
    if (!(await deps.public_host(new URL(device.endpoint).hostname))) return 0

    const answered = await deps.fetch(device.endpoint, {
      ...request,
      redirect: 'manual',
      signal: AbortSignal.timeout(WAIT_MS),
    })
    await answered.body?.cancel()

    return answered.status
  } catch {
    return 0
  }
}

const worthRetrying = (status: number): boolean => status === 0 || status === 429 || status >= 500

const inTurn = createLanes({ all: 32, each: [2, 16], waiting: 5000, waiting_each: 60 })

const forget = ({ db }: Pick<Deps, 'db'>, { endpoint }: DeviceRow): void => {
  db.delete(pushDevice).where(eq(pushDevice.endpoint, endpoint)).run()
}

const noteFailure = (deps: Deps, device: DeviceRow, reason: string): void => {
  const { db, now, warn } = deps
  const { hostname } = new URL(device.endpoint)
  const at = now()
  warn(`Could not send a push notice through ${hostname}: ${reason}`)

  const found = db.select().from(pushDevice).where(eq(pushDevice.id, device.id)).get()
  if (found === undefined) return

  const failing_since = found.failing_since ?? at.toISOString()
  const failures = found.failures + 1
  if (failures >= GIVE_UP_AFTER && Date.parse(failing_since) < at.getTime() - GIVE_UP_AFTER_MS) {
    return forget(deps, device)
  }

  db.update(pushDevice).set({ failing_since, failures }).where(eq(pushDevice.endpoint, device.endpoint)).run()
}

export const deviceKept = ({ db }: Pick<Deps, 'db'>, { id }: DeviceRow): boolean =>
  db.select({ id: pushDevice.id }).from(pushDevice).where(eq(pushDevice.id, id)).get() !== undefined

const deliver = async (
  deps: Deps,
  device: DeviceRow,
  message: PushMessage,
  wanted: () => boolean,
): Promise<void> => {
  const { hostname } = new URL(device.endpoint)
  let last = 'no answer'

  for (const pause of [0, ...PAUSES_MS]) {
    if (pause > 0) await deps.wait(pause)

    const status = await inTurn([device.account_id, hostname], async () =>
      wanted() ? attempt(deps, device, message) : 'unwanted',
    )
    if (status === 'full') deps.warn('Too many push notices are waiting; one was dropped.')
    if (typeof status !== 'number') return
    if (status === 404 || status === 410) return forget(deps, device)
    if (status >= 200 && status < 300) {
      deps.db
        .update(pushDevice)
        .set({ failing_since: null, failures: 0 })
        .where(and(eq(pushDevice.endpoint, device.endpoint), isNotNull(pushDevice.failing_since)))
        .run()

      return
    }

    last = status === 0 ? 'no answer' : String(status)
    if (!worthRetrying(status)) break
  }

  noteFailure(deps, device, last)
}

export const sendPush = async (
  deps: Deps,
  device: DeviceRow,
  message: PushMessage,
  wanted: () => boolean = () => deviceKept(deps, device),
): Promise<void> => {
  try {
    await deliver(deps, device, message, wanted)
  } catch (failure) {
    deps.warn(`Could not send a push notice: ${String(failure)}`)
  }
}

export const liveSession = ({ now }: Pick<Deps, 'now'>) =>
  sql`exists (select 1 from session s where s.token_hash = ${pushDevice.session_hash} and s.expires_at > ${now().toISOString()})`

const OWN_TEXTS = {
  en: {
    test: 'This is what a notification looks like.',
    lapsed: 'Notifications have stopped here because your sign-in ran out. Sign in to turn them on again.',
  },
  sv: {
    test: 'Så här ser en avisering ut.',
    lapsed: 'Aviseringarna har upphört här eftersom inloggningen gått ut. Logga in för att slå på dem igen.',
  },
}

const once = (devices: DeviceRow[]): DeviceRow[] => [
  ...new Map(devices.map((device) => [device.endpoint, device])).values(),
]

export const testPush = async (deps: Deps, accountId: string): Promise<void> => {
  const devices = deps.db
    .select()
    .from(pushDevice)
    .where(and(eq(pushDevice.account_id, accountId), liveSession(deps)))
    .all()

  await Promise.all(
    once(devices).map((device) =>
      sendPush(deps, device, {
        title: 'Oratorium',
        body: OWN_TEXTS[device.language].test,
        url: `${deps.config.public_url}/admin/notifications`,
        tag: 'test',
      }),
    ),
  )
}

export const endLapsed = async (deps: Deps): Promise<void> => {
  const { db, config } = deps
  const lapsed = db
    .select({ device: pushDevice, name: site.name, origins: site.origins })
    .from(pushDevice)
    .leftJoin(site, eq(site.id, pushDevice.site_id))
    .where(not(liveSession(deps)))
    .all()

  for (const { device } of lapsed) db.delete(pushDevice).where(eq(pushDevice.id, device.id)).run()

  const silent = lapsed.filter(
    ({ device }) =>
      db
        .select({ id: pushDevice.id })
        .from(pushDevice)
        .where(
          and(
            eq(pushDevice.endpoint, device.endpoint),
            device.site_id === null
              ? isNull(pushDevice.site_id)
              : or(isNull(pushDevice.site_id), eq(pushDevice.site_id, device.site_id)),
          ),
        )
        .get() === undefined,
  )

  await Promise.all(
    silent.map(({ device, name, origins }) =>
      sendPush(
        deps,
        device,
        {
          title: name ?? 'Oratorium',
          body: OWN_TEXTS[device.language].lapsed,
          url: origins?.[0] ?? `${config.public_url}/admin/notifications`,
          tag: 'lapsed',
        },
        () => true,
      ),
    ),
  )
}
