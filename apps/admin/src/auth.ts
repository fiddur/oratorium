import type { Session } from '@oratorium/shared'

const WATCH_MS = 800

const SETTLE_MS = 2500

const PATIENCE_MS = 15 * 60_000

const PASS_KEY = 'oratorium-admin-pass'

export type SignInFailure = 'popup' | 'refused' | 'closed' | 'expired'

export type SignInResult = { session: Session } | { failed: SignInFailure }

export interface SignInOptions {
  provider_id?: string | undefined
  setup_token?: string | undefined
  late?: ((session: Session) => void) | undefined
}

interface Ticket {
  ticket: string
  state: string
}

const postJson = (path: string, body: unknown): Promise<Response | undefined> =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => undefined)

const ticketFor = async (setup_token: string | undefined): Promise<Ticket | undefined> => {
  const response = await postJson('/api/auth/tickets', {
    site_id: null,
    return_url: location.href.split('#')[0],
    ...(setup_token === undefined ? {} : { setup_token }),
  })
  if (response?.ok !== true) return undefined

  const answered: Ticket = await response.json()

  return answered
}

const claim = async (ticket: string, code: string): Promise<SignInResult> => {
  const response = await postJson('/api/auth/claim', { ticket, code })
  if (response?.status !== 200) return { failed: 'expired' }

  const session: Session = await response.json()

  return { session }
}

const passOf = (data: unknown): string | undefined =>
  typeof data === 'object' && data !== null && 'oratorium' in data && typeof data.oratorium === 'string'
    ? data.oratorium
    : undefined

const AWAY_KEY = 'oratorium-admin-away'

const ownWindow = (): boolean => matchMedia('(display-mode: standalone)').matches

const ticketAway = (state: string | undefined): string | undefined => {
  const [ticket, kept] = localStorage.getItem(AWAY_KEY)?.split(' ') ?? []

  return kept !== undefined && kept === state ? ticket : undefined
}

export const takePass = async (): Promise<Session | undefined> => {
  const pass = /^#oratorium-pass=([\w.-]+)$/.exec(location.hash)?.[1]
  if (pass === undefined) return undefined

  history.replaceState(null, '', location.pathname + location.search)
  const [state, code = ''] = pass.split('.')
  const ticket = ticketAway(state)
  if (ticket !== undefined) {
    localStorage.removeItem(AWAY_KEY)
    const result = await claim(ticket, code)

    return 'session' in result ? result.session : undefined
  }

  localStorage.setItem(PASS_KEY, pass)
  window.close()

  return undefined
}

type Answer = { code: string } | { failed: SignInFailure }

const passFor = (state: string, popup: Window, late: (code: string) => void): Promise<Answer> =>
  new Promise((resolve) => {
    let told = false
    const stop = (): void => {
      removeEventListener('message', onMessage)
      removeEventListener('storage', onStorage)
      clearInterval(watch)
      clearTimeout(patience)
    }
    const tell = (answer: Answer): void => {
      if (told) return

      told = true
      resolve(answer)
    }
    const take = (pass: string | undefined): void => {
      const [given, code] = pass?.split('.') ?? []
      if (given !== state || code === undefined) return

      stop()
      if (told) late(code)
      else tell({ code })
    }
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.origin === location.origin) take(passOf(event.data))
    }
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== PASS_KEY || event.newValue === null) return

      localStorage.removeItem(PASS_KEY)
      take(event.newValue)
    }
    const watch = setInterval(() => {
      if (!popup.closed) return

      clearInterval(watch)
      setTimeout(() => tell({ failed: 'closed' }), SETTLE_MS)
    }, WATCH_MS)
    const patience = setTimeout(() => {
      stop()
      tell({ failed: 'expired' })
    }, PATIENCE_MS)

    addEventListener('message', onMessage)
    addEventListener('storage', onStorage)
  })

const startOf = (state: string, provider_id: string | undefined): string =>
  provider_id === undefined
    ? `/auth/login?state=${encodeURIComponent(state)}`
    : `/auth/start/${encodeURIComponent(provider_id)}?state=${encodeURIComponent(state)}`

const leaveFor = async (provider_id: string | undefined): Promise<SignInResult> => {
  const made = await ticketFor(undefined)
  if (made === undefined) return { failed: 'refused' }

  localStorage.setItem(AWAY_KEY, `${made.ticket} ${made.state}`)
  location.assign(startOf(made.state, provider_id))

  return new Promise(() => undefined)
}

export const signIn = async ({
  provider_id,
  setup_token,
  late,
}: SignInOptions = {}): Promise<SignInResult> => {
  if (ownWindow() && setup_token === undefined) return leaveFor(provider_id)

  const popup = window.open('', 'oratorium-login', 'popup,width=460,height=640')
  if (popup === null) return { failed: 'popup' }

  const made = await ticketFor(setup_token)
  if (made === undefined) {
    popup.close()

    return { failed: 'refused' }
  }

  popup.location.href = startOf(made.state, provider_id)

  const answer = await passFor(made.state, popup, (code) => {
    void claim(made.ticket, code).then((result) => {
      if ('session' in result) late?.(result.session)
    })
  })
  if (!popup.closed) popup.close()

  return 'failed' in answer ? answer : claim(made.ticket, answer.code)
}

const FAILURES: Record<SignInFailure, string> = {
  popup: 'Your browser stopped the sign-in window. Allow pop-ups for this page and try again.',
  refused: 'The server did not start the sign-in. Try again in a moment.',
  closed:
    'The sign-in window seems to be closed. If you are still signing in there, carry on: this page follows.',
  expired: 'The sign-in took too long and was given up. Try again.',
}

export const signInSentence = (failure: SignInFailure): string => FAILURES[failure]
