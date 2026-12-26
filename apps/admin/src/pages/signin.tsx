import type { AdminMe, Session } from '@oratorium/shared'

import { useState } from 'preact/hooks'

import type { SignInFailure } from '../auth.ts'

import { keepToken } from '../api.ts'
import { ownWindow, signIn, signInSentence } from '../auth.ts'
import { useTitle } from '../hooks.ts'
import { Lone, Problem, Said } from '../parts.tsx'

interface Props {
  seen: AdminMe
  failed: SignInFailure | undefined
  done: () => void
}

export const SignIn = ({ seen, failed, done }: Props) => {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(() => (failed === undefined ? undefined : signInSentence(failed)))

  useTitle('Sign in')

  const start = (provider_id: string) => {
    setBusy(true)
    setFailure(undefined)
    const enter = (session: Session): void => {
      keepToken(session.token)
      done()
    }
    void signIn({ provider_id, late: enter, may_leave: true }).then((result) => {
      setBusy(false)
      if ('failed' in result) return setFailure(signInSentence(result.failed))

      enter(result.session)
    })
  }

  return (
    <Lone>
      <div>
        <h1 class="hero">Sign in to Oratorium</h1>
        <p class="quiet">
          {location.pathname === '/admin/notifications'
            ? 'to choose your notifications. Use the same sign-in as when you comment.'
            : `to look after the comments on ${location.host}`}
        </p>
      </div>
      {seen.setup_open ? (
        <p class="note">
          This server has no admin yet. Open the setup link that the server wrote in its log when it started.
        </p>
      ) : null}
      {seen.providers.length === 0 ? (
        <p>No sign-in provider is switched on yet.</p>
      ) : (
        <div class="idps">
          {seen.providers.map((provider) => (
            <button
              key={provider.id}
              type="button"
              class="idp"
              disabled={busy}
              onClick={() => start(provider.id)}
            >
              <span class="logo" aria-hidden="true">
                {provider.label.slice(0, 1)}
              </span>
              Continue with {provider.label}
            </button>
          ))}
        </div>
      )}
      <Said>{busy ? 'Waiting for you to finish in the sign-in window…' : ''}</Said>
      <Problem failure={failure} />
      <p class="foot bottom">
        {ownWindow() ? null : 'Signing in happens in a small window that closes by itself. '}
        By signing in you agree to the <a href="/terms">terms of use</a>. See also the{' '}
        <a href="/privacy">privacy policy</a>.
      </p>
    </Lone>
  )
}
