import type { AdminMe, Provider, ServerInfo, Session } from '@oratorium/shared'

import { useMemo, useState } from 'preact/hooks'

import { isApiError, keepToken, makeApi } from '../api.ts'
import { signIn, signInSentence } from '../auth.ts'
import { useLoad, useTitle } from '../hooks.ts'
import { Lone, Problem, Said } from '../parts.tsx'
import { ProviderForm } from './providers.tsx'

const Done = () => (
  <Lone>
    <div>
      <h1 class="hero">Setup is already done</h1>
      <p class="quiet">This server has an admin, so the setup link no longer does anything.</p>
    </div>
    <p>
      <a class="button primary large" href="/admin/">
        Go to sign in
      </a>
    </p>
  </Lone>
)

const BadLink = ({ missing }: { missing: boolean }) => (
  <Lone>
    <div>
      <h1 class="hero">This setup link does not work</h1>
      <p class="quiet">
        {missing
          ? 'The link has lost its token.'
          : 'The token in the link is not the one this server expects.'}{' '}
        Copy the whole link from the server log, where it is written each time the server starts without an
        admin.
      </p>
    </div>
  </Lone>
)

const Added = ({ providers }: { providers: Provider[] }) =>
  providers.length === 0 ? null : (
    <ul class="added">
      {providers.map((provider) => (
        <li key={provider.id}>
          <span class="logo" aria-hidden="true">
            {provider.label.slice(0, 1)}
          </span>
          <strong>{provider.label}</strong>
          <span class={provider.enabled ? 'chip on' : 'chip line quiet'}>
            {provider.enabled ? 'On' : 'Off'}
          </span>
        </li>
      ))}
    </ul>
  )

const Become = ({ token, ready }: { token: string; ready: boolean }) => {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()

  const become = () => {
    setBusy(true)
    setFailure(undefined)
    const enter = (session: Session): void => {
      keepToken(session.token)
      location.assign('/admin/')
    }
    void signIn({ setup_token: token, late: enter }).then((result) => {
      setBusy(false)
      if ('failed' in result) return setFailure(signInSentence(result.failed))

      enter(result.session)
    })
  }

  return (
    <section class="stack-lg" aria-labelledby="step-2">
      <h2 id="step-2" class="step">
        2. Sign in
      </h2>
      <p>
        <button type="button" class="button primary large" disabled={!ready || busy} onClick={become}>
          Sign in and become the admin
        </button>
      </p>
      {ready ? null : <p class="hint">Add a provider that is switched on first.</p>}
      <Said>{busy ? 'Waiting for you to finish in the sign-in window…' : ''}</Said>
      <Problem failure={failure} />
    </section>
  )
}

const Steps = ({ token, dev_login }: { token: string; dev_login: boolean }) => {
  const api = useMemo(() => makeApi({ setup_token: token }), [token])
  const [adding, setAdding] = useState(false)
  const [said, setSaid] = useState('')
  const providers = useLoad(() => api.get<Provider[]>('/api/admin/providers'), [token])
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [token])
  const added = providers.data ?? []

  if (isApiError(providers.failure) && providers.failure.status === 403) return <BadLink missing={false} />

  return (
    <Lone wide>
      <div>
        <h1 class="hero">Set up Oratorium</h1>
        <p class="quiet">
          This server has no admin yet. Add a way to sign in, then sign in with it: the first person to do so
          from this page becomes the admin.
        </p>
      </div>
      <Problem failure={providers.failure ?? info.failure} />

      <section class="stack-lg" aria-labelledby="step-1">
        <h2 id="step-1" class="step">
          1. Add a sign-in provider
        </h2>
        <Added providers={added} />
        <Said>{said}</Said>
        {providers.data === undefined || info.data === undefined ? null : added.length === 0 || adding ? (
          <ProviderForm
            key={added.length}
            api={api}
            provider={undefined}
            public_url={info.data.public_url}
            dev_login={dev_login}
            first
            saved={(provider) => {
              setAdding(false)
              setSaid(`${provider.label} is added. You can add more later, under Sign-in providers.`)
              void providers.reload()
            }}
            removed={() => undefined}
          />
        ) : (
          <p>
            <button type="button" class="button" onClick={() => setAdding(true)}>
              Add another provider
            </button>
          </p>
        )}
      </section>

      <Become
        token={token}
        ready={added.some((provider) => provider.enabled && (provider.kind !== 'dev' || dev_login))}
      />
    </Lone>
  )
}

export const Setup = ({ seen }: { seen: AdminMe }) => {
  const token = new URLSearchParams(location.search).get('token') ?? ''

  useTitle('Set up')

  if (!seen.setup_open) return <Done />

  return token === '' ? <BadLink missing /> : <Steps token={token} dev_login={seen.dev_login} />
}
