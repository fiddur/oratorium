import type { Session } from '@oratorium/shared'

const POLL_MS = 1200

const PATIENCE_MS = 5 * 60_000

export type SignInFailure = 'popup' | 'refused' | 'closed' | 'expired'

export type SignInResult = { session: Session } | { failed: SignInFailure }

export interface SignInOptions {
  provider_id?: string | undefined
  setup_token?: string | undefined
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
    ...(setup_token === undefined ? {} : { setup_token }),
  })
  if (response?.ok !== true) return undefined

  const answered: Ticket = await response.json()

  return answered
}

const claim = async (ticket: string): Promise<Session | 'waiting' | 'gone'> => {
  const response = await postJson('/api/auth/claim', { ticket })
  if (response === undefined || response.status === 202) return 'waiting'
  if (response.status !== 200) return 'gone'

  const session: Session = await response.json()

  return session
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

const waitFor = async (ticket: string, popup: Window, until: number): Promise<SignInResult> => {
  if (Date.now() > until) return { failed: 'expired' }

  await pause(POLL_MS)

  const closed = popup.closed
  const answer = await claim(ticket)
  if (answer === 'gone') return { failed: 'expired' }
  if (answer === 'waiting') return closed ? { failed: 'closed' } : waitFor(ticket, popup, until)

  return { session: answer }
}

export const signIn = ({ provider_id, setup_token }: SignInOptions = {}): Promise<SignInResult> => {
  const popup = window.open('', 'oratorium-login', 'popup,width=460,height=640')
  if (popup === null) return Promise.resolve({ failed: 'popup' })

  const run = async (): Promise<SignInResult> => {
    const made = await ticketFor(setup_token)
    if (made === undefined) return { failed: 'refused' }

    const state = encodeURIComponent(made.state)
    popup.location.href =
      provider_id === undefined
        ? `/auth/login?state=${state}`
        : `/auth/start/${encodeURIComponent(provider_id)}?state=${state}`

    return waitFor(made.ticket, popup, Date.now() + PATIENCE_MS)
  }

  return run().then((result) => {
    if (!popup.closed) popup.close()

    return result
  })
}

const FAILURES: Record<SignInFailure, string> = {
  popup: 'Your browser stopped the sign-in window. Allow pop-ups for this page and try again.',
  refused: 'The server did not start the sign-in. Try again in a moment.',
  closed: 'The sign-in window was closed before you were signed in.',
  expired: 'The sign-in took too long and was given up. Try again.',
}

export const signInSentence = (failure: SignInFailure): string => FAILURES[failure]
