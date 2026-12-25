import type { Provider, ProviderKind, ServerInfo } from '@oratorium/shared'

import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Page } from '../shared.ts'

import { signIn, signInSentence } from '../auth.ts'
import { useLoad, useTitle } from '../hooks.ts'
import { CheckIcon, CopyButton, DownIcon, Problem, Said, UpIcon } from '../parts.tsx'
import { pick, slugOf, slugProblem } from '../text.ts'
import { Remove } from './sites.tsx'

interface Preset {
  key: string
  name: string
  kind: ProviderKind
  id: string
  label: string
  issuer: string
  where?: { text: string; href: string }
}

const GOOGLE: Preset = {
  key: 'google',
  name: 'Google',
  kind: 'oidc',
  id: 'google',
  label: 'Google',
  issuer: 'https://accounts.google.com',
  where: { text: 'Google Cloud Console', href: 'https://console.cloud.google.com/apis/credentials' },
}

const OTHER: Preset = {
  key: 'other',
  name: 'Other OpenID Connect provider',
  kind: 'oidc',
  id: '',
  label: '',
  issuer: '',
}

const DEV: Preset = {
  key: 'dev',
  name: 'Test sign-in',
  kind: 'dev',
  id: 'dev',
  label: 'Test sign-in',
  issuer: '',
}

const MASTODON: Preset = {
  key: 'mastodon',
  name: 'Mastodon and the fediverse',
  kind: 'mastodon',
  id: 'mastodon',
  label: 'Mastodon',
  issuer: '',
}

const PRESETS: Preset[] = [
  GOOGLE,
  {
    key: 'facebook',
    name: 'Facebook',
    kind: 'facebook',
    id: 'facebook',
    label: 'Facebook',
    issuer: '',
    where: { text: 'Meta for Developers', href: 'https://developers.facebook.com/apps/' },
  },
  {
    key: 'microsoft',
    name: 'Microsoft',
    kind: 'oidc',
    id: 'microsoft',
    label: 'Microsoft',
    issuer: 'https://login.microsoftonline.com/common/v2.0',
    where: { text: 'Microsoft Entra admin center', href: 'https://entra.microsoft.com/' },
  },
  {
    key: 'gitlab',
    name: 'GitLab',
    kind: 'oidc',
    id: 'gitlab',
    label: 'GitLab',
    issuer: 'https://gitlab.com',
    where: { text: 'GitLab applications page', href: 'https://gitlab.com/-/user_settings/applications' },
  },
  MASTODON,
  OTHER,
  DEV,
]

const KINDS: Record<ProviderKind, string> = {
  oidc: 'OpenID Connect',
  facebook: 'Facebook Login',
  mastodon: 'Mastodon and the fediverse',
  dev: 'Test sign-in',
}

const presetOf = (provider: Provider | undefined, fallback: Preset): Preset =>
  provider === undefined
    ? fallback
    : (PRESETS.find(
        (preset) =>
          preset.kind === provider.kind && (provider.kind !== 'oidc' || preset.issuer === provider.issuer),
      ) ?? OTHER)

type Checked = 'none' | 'busy' | 'yes' | 'no'

interface IssuerProps {
  api: Api
  issuer: string
  change: (issuer: string) => void
}

const Issuer = ({ api, issuer, change }: IssuerProps) => {
  const [checked, setChecked] = useState<Checked>('none')

  const check = () => {
    setChecked('busy')
    void api
      .post<{ ok: boolean }>('/api/admin/discover', { issuer: issuer.trim() })
      .then((answer) => setChecked(answer.ok ? 'yes' : 'no'))
      .catch(() => setChecked('no'))
  }

  return (
    <div class="f">
      <label for="p-issuer">Issuer address</label>
      <div class="inline">
        <input
          id="p-issuer"
          class="field mono"
          type="url"
          required
          maxLength={300}
          placeholder="https://"
          aria-describedby="p-issuer-says"
          value={issuer}
          onInput={(event) => {
            change(event.currentTarget.value)
            setChecked('none')
          }}
        />
        <button
          type="button"
          class="button"
          disabled={checked === 'busy' || issuer.trim() === ''}
          onClick={check}
        >
          Check
        </button>
      </div>
      <small
        id="p-issuer-says"
        role="status"
        class={checked === 'yes' ? 'good' : checked === 'no' ? 'bad' : ''}
      >
        {checked === 'yes' ? (
          <>
            <CheckIcon /> The provider answered and describes itself there.
          </>
        ) : checked === 'no' ? (
          'Nothing at that address describes an OpenID Connect provider. Look for a typo, or ask the provider for its issuer address.'
        ) : checked === 'busy' ? (
          'Asking the provider…'
        ) : (
          'Where the provider describes itself. Check asks it now.'
        )}
      </small>
    </div>
  )
}

const Redirect = ({ address, preset, label }: { address: string; preset: Preset; label: string }) => (
  <div class="f">
    <span class="label">
      Redirect address to register with {label.trim() === '' ? 'the provider' : label}
    </span>
    <div class="inline">
      <code class="mono shown">{address}</code>
      <CopyButton text={address} />
    </div>
    <small>
      {preset.where === undefined ? (
        'Register a client with the provider, give it this address, and paste its ID and secret below.'
      ) : (
        <>
          Create the client in the{' '}
          <a href={preset.where.href} target="_blank" rel="noreferrer">
            {preset.where.text}
          </a>{' '}
          and paste its ID and secret below.
        </>
      )}
    </small>
  </div>
)

const Looks = ({ label }: { label: string }) => (
  <div class="looks">
    Looks like
    <span class="idp small">
      <span class="logo" aria-hidden="true">
        {label.trim().slice(0, 1) || '?'}
      </span>
      {label.trim() === '' ? 'Button text' : label}
    </span>
  </div>
)

const TrySignIn = ({ provider, tell }: { provider: Provider; tell: (said: string) => void }) => (
  <button
    type="button"
    class="button large"
    disabled={!provider.enabled}
    title={provider.enabled ? undefined : 'Switch the provider on and save first.'}
    onClick={() => {
      tell('Waiting for you to finish in the sign-in window…')
      void signIn({ provider_id: provider.id }).then(async (result) => {
        if ('failed' in result) return tell(signInSentence(result.failed))

        await fetch('/api/logout', {
          method: 'POST',
          headers: { authorization: `Bearer ${result.session.token}` },
        }).catch(() => undefined)
        tell(
          `It works: ${provider.label} signed you in as ${result.session.me.name}. You stay signed in as before.`,
        )
      })
    }}
  >
    Try signing in
  </button>
)

interface Draft {
  preset: Preset
  id: string
  touched: boolean
  label: string
  issuer: string
  client_id: string
  client_secret: string
  scopes: string
  enabled: boolean
}

const draftOf = (provider: Provider | undefined, fallback: Preset): Draft => {
  const preset = presetOf(provider, fallback)

  return {
    preset,
    id: provider?.id ?? preset.id,
    touched: false,
    label: provider?.label ?? preset.label,
    issuer: provider?.issuer ?? preset.issuer,
    client_id: provider?.client_id ?? '',
    client_secret: '',
    scopes: provider?.scopes ?? '',
    enabled: provider?.enabled ?? true,
  }
}

const keyless = (kind: ProviderKind): boolean => kind === 'dev' || kind === 'mastodon'

const bodyOf = (draft: Draft, kind: ProviderKind) => ({
  id: draft.id,
  kind,
  label: draft.label,
  issuer: kind === 'oidc' ? draft.issuer.trim() : null,
  client_id: keyless(kind) ? '' : draft.client_id,
  scopes: keyless(kind) ? '' : draft.scopes,
  enabled: draft.enabled,
  ...(keyless(kind) || draft.client_secret === '' ? {} : { client_secret: draft.client_secret }),
})

interface PartProps {
  draft: Draft
  set: (change: Partial<Draft>) => void
  provider: Provider | undefined
}

const usable = (preset: Preset, dev_login: boolean, provider: Provider | undefined): boolean =>
  preset.kind !== 'dev' || dev_login || provider?.kind === 'dev'

const Basics = ({ draft, set, provider, dev_login }: PartProps & { dev_login: boolean }) => {
  const fresh = provider === undefined

  const choose = (key: string) => {
    const preset = PRESETS.find((entry) => entry.key === key) ?? draft.preset
    set({ preset, id: preset.id, label: preset.label, issuer: preset.issuer, touched: false })
  }

  return (
    <div class="pair">
      <div class="f">
        <label for="p-kind">Kind</label>
        <select
          id="p-kind"
          class="field"
          disabled={!fresh}
          value={draft.preset.key}
          onChange={(event) => choose(event.currentTarget.value)}
        >
          {PRESETS.filter((entry) => usable(entry, dev_login, provider)).map((entry) => (
            <option key={entry.key} value={entry.key}>
              {entry.name}
            </option>
          ))}
        </select>
        <small>{fresh ? 'Fills in what is known about the provider.' : 'Fixed once created.'}</small>
      </div>
      <div class="f">
        <label for="p-label">Button text</label>
        <input
          id="p-label"
          class="field"
          type="text"
          required
          maxLength={40}
          value={draft.label}
          onInput={(event) => {
            const label = event.currentTarget.value
            set(
              fresh && draft.preset.key === 'other' && !draft.touched
                ? { label, id: slugOf(label) }
                : { label },
            )
          }}
        />
      </div>
      <div class="f">
        <label for="p-slug">ID</label>
        <input
          id="p-slug"
          class="field mono"
          type="text"
          required
          maxLength={40}
          readOnly={!fresh}
          aria-describedby="p-slug-help"
          value={draft.id}
          onInput={(event) => set({ id: event.currentTarget.value, touched: true })}
        />
        <small id="p-slug-help">
          {draft.preset.kind === 'dev' ? '' : 'Part of the redirect address. '}
          {fresh ? 'Lowercase letters, digits and hyphens. ' : ''}Fixed once created.
        </small>
      </div>
    </div>
  )
}

const Client = ({ draft, set, provider, usual }: PartProps & { usual: string }) => (
  <>
    <div class="pair">
      <div class="f">
        <label for="p-id">Client ID</label>
        <input
          id="p-id"
          class="field mono"
          type="text"
          required
          maxLength={300}
          autocomplete="off"
          value={draft.client_id}
          onInput={(event) => set({ client_id: event.currentTarget.value })}
        />
      </div>
      <div class="f">
        <label for="p-secret">Client secret</label>
        <input
          id="p-secret"
          class="field"
          type="password"
          maxLength={500}
          autocomplete="new-password"
          required={provider?.has_secret !== true}
          placeholder={provider?.has_secret === true ? 'Saved. Leave empty to keep it.' : ''}
          aria-describedby="p-secret-help"
          value={draft.client_secret}
          onInput={(event) => set({ client_secret: event.currentTarget.value })}
        />
        <small id="p-secret-help">Cannot be read back.</small>
      </div>
    </div>
    <div class="f">
      <label for="p-scopes">Asks the provider for</label>
      <input
        id="p-scopes"
        class="field mono"
        type="text"
        maxLength={200}
        placeholder={usual}
        aria-describedby="p-scopes-help"
        value={draft.scopes}
        onInput={(event) => set({ scopes: event.currentTarget.value })}
      />
      <small id="p-scopes-help">
        Leave empty for the usual, <code>{usual}</code>. Name and picture are shown with comments. The email
        address is only used for notices and is shown to nobody but the admin.
      </small>
    </div>
  </>
)

export interface ProviderFormProps {
  api: Api
  provider: Provider | undefined
  public_url: string
  dev_login: boolean
  first?: boolean
  saved: (provider: Provider, said: string) => void
  removed: (said: string) => void
}

const SPECIAL = { taken: 'That ID is already used by another provider. Pick another one.' }

interface EndProps {
  api: Api
  provider: Provider
  tell: (said: string) => void
  removed: (said: string) => void
}

const Ending = ({ api, provider, tell, removed, busy }: EndProps & { busy: boolean }) => (
  <>
    <div class="ends">
      <div class="row">
        <button type="submit" class="button primary large" disabled={busy}>
          Save
        </button>
        <TrySignIn provider={provider} tell={tell} />
      </div>
      <Remove
        what="provider"
        warning={`Remove ${provider.label}? The people who used it keep their comments, but they can no longer sign in. If you sign in through it yourself, first sign in through another provider and make that account an admin under People, or nobody can manage this server.`}
        remove={() =>
          api
            .remove(`/api/admin/providers/${encodeURIComponent(provider.id)}`)
            .then(() => removed(`${provider.label} is removed.`))
        }
      />
    </div>
    <p class="hint tucked">
      Removing a provider keeps the comments of the people who used it, but they can no longer sign in.
    </p>
  </>
)

export const ProviderForm = ({
  api,
  provider,
  public_url,
  dev_login,
  first = false,
  saved,
  removed,
}: ProviderFormProps) => {
  const [draft, setDraft] = useState(() => draftOf(provider, first && dev_login ? DEV : GOOGLE))
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [failure, setFailure] = useState<unknown>()
  const set = (change: Partial<Draft>) => setDraft((was) => ({ ...was, ...change }))
  const kind = provider?.kind ?? draft.preset.kind

  const save = () => {
    const problem = slugProblem(draft.id, 'ID')
    if (problem !== undefined) return setFailure(problem)

    setBusy(true)
    setFailure(undefined)
    setSaid('')
    void (
      provider === undefined
        ? api.post<Provider>('/api/admin/providers', bodyOf(draft, kind))
        : api.put<Provider>(`/api/admin/providers/${encodeURIComponent(provider.id)}`, bodyOf(draft, kind))
    )
      .then((answer) => {
        set({ client_secret: '' })
        saved(answer, provider === undefined ? `${answer.label} is added.` : 'Saved.')
      })
      .catch(setFailure)
      .then(() => setBusy(false))
  }

  return (
    <form
      class="card form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <Basics draft={draft} set={set} provider={provider} dev_login={dev_login} />

      {kind === 'oidc' ? (
        <Issuer api={api} issuer={draft.issuer} change={(issuer) => set({ issuer })} />
      ) : null}

      {kind === 'mastodon' && (
        <p class="hint">
          People type the server their account lives on and sign in there. Nothing needs registering:
          Oratorium introduces itself to each server the first time someone uses it. It asks for leave to read
          the profile and to post, and posts a comment from the person's account only while they leave the box
          ticked. Replies to such a post are shown under the comment.
        </p>
      )}

      {kind === 'dev' && (
        <p class="hint">
          Test sign-in lets anyone sign in under any name, without a password. It is for trying things out and
          only works while the server runs with DEV_LOGIN=1.
        </p>
      )}

      {keyless(kind) ? null : (
        <>
          <Redirect
            address={
              provider?.redirect_uri ?? `${public_url}/auth/${draft.id === '' ? 'ID' : draft.id}/callback`
            }
            preset={draft.preset}
            label={draft.label}
          />
          <Client
            draft={draft}
            set={set}
            provider={provider}
            usual={kind === 'facebook' ? 'public_profile email' : 'openid profile email'}
          />
        </>
      )}

      <div class="ends split">
        <label class="option">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => set({ enabled: event.currentTarget.checked })}
          />
          Offer this provider to commenters
        </label>
        <Looks label={draft.label} />
      </div>

      <Said>{said}</Said>
      <Problem failure={failure} special={SPECIAL} />

      {provider === undefined || first ? (
        <div class="ends">
          <button type="submit" class="button primary large" disabled={busy}>
            {first ? 'Add this provider' : 'Save'}
          </button>
        </div>
      ) : (
        <Ending api={api} provider={provider} tell={setSaid} removed={removed} busy={busy} />
      )}
    </form>
  )
}

interface ListProps {
  providers: Provider[]
  chosen: string | undefined
  adding: boolean
  move: (index: number, by: number) => void
}

const List = ({ providers, chosen, adding, move }: ListProps) => (
  <nav class="list roomy" aria-label="Sign-in providers">
    {providers.map((provider, index) => (
      <div key={provider.id} class="entry">
        <a
          class="item"
          href={`/admin/providers/${provider.id}`}
          aria-current={provider.id === chosen ? 'true' : undefined}
        >
          <span>
            <strong>{provider.label}</strong>
            <small>{KINDS[provider.kind]}</small>
          </span>
          <span class={provider.enabled ? 'chip on' : 'chip line quiet'}>
            {provider.enabled ? 'On' : 'Off'}
          </span>
        </a>
        <span class="order">
          <button
            type="button"
            class="icon tiny"
            aria-label={`Move ${provider.label} up`}
            title="Move up"
            disabled={index === 0}
            onClick={() => move(index, -1)}
          >
            <UpIcon />
          </button>
          <button
            type="button"
            class="icon tiny"
            aria-label={`Move ${provider.label} down`}
            title="Move down"
            disabled={index === providers.length - 1}
            onClick={() => move(index, 1)}
          >
            <DownIcon />
          </button>
        </span>
      </div>
    ))}
    <a class="item add" href="/admin/providers/new" aria-current={adding ? 'true' : undefined}>
      Add a provider
    </a>
  </nav>
)

export const Providers = ({ api, dev_login, id }: Page & { id?: string }) => {
  const { route } = useLocation()
  const [said, setSaid] = useState({ text: '', at: '' })
  const [failure, setFailure] = useState<unknown>()
  const providers = useLoad(() => api.get<Provider[]>('/api/admin/providers'), [])
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [])
  const { adding, chosen } = pick(providers.data, id)

  useTitle(adding ? 'Add a sign-in provider' : (chosen?.label ?? 'Sign-in providers'))

  const move = (index: number, by: number) => {
    const ids = (providers.data ?? []).map((provider) => provider.id)
    const moved = ids[index]
    const other = ids[index + by]
    if (moved === undefined || other === undefined) return

    ids[index] = other
    ids[index + by] = moved
    setFailure(undefined)
    void api
      .put('/api/admin/providers-order', { ids })
      .then(providers.reload)
      .then(() => setSaid({ text: 'The new order is saved.', at: id ?? '' }))
      .catch(setFailure)
  }

  return (
    <>
      <div class="crumbs">
        <h1>Sign-in providers</h1>
        <p class="lead">
          Commenters sign in with one of these. Each one that is switched on becomes a button, in this order,
          on every site.
        </p>
      </div>
      <Said>{said.at === (id ?? '') ? said.text : ''}</Said>
      <Problem failure={failure ?? providers.failure ?? info.failure} />
      {providers.data === undefined || info.data === undefined ? null : (
        <div class="columns">
          <List providers={providers.data} chosen={chosen?.id} adding={adding} move={move} />
          {adding || chosen !== undefined ? (
            <ProviderForm
              key={chosen?.id ?? 'new'}
              api={api}
              provider={chosen}
              public_url={info.data.public_url}
              dev_login={dev_login}
              saved={(provider, text) => {
                setSaid({ text, at: provider.id })
                void providers.reload().then(() => route(`/admin/providers/${provider.id}`, true))
              }}
              removed={(text) => {
                setSaid({ text, at: '' })
                void providers.reload().then(() => route('/admin/providers', true))
              }}
            />
          ) : (
            <p class="empty">There is no provider with the ID “{id}”. Pick one from the list, or add it.</p>
          )}
        </div>
      )}
    </>
  )
}
