import type { Operator, ServerInfo } from '@oratorium/shared'

import { useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Page } from '../shared.ts'

import { useLoad, useTitle } from '../hooks.ts'
import { Problem, Said } from '../parts.tsx'
import { countOf, sizeOf } from '../text.ts'

const OperatorForm = ({ api, operator }: { api: Api; operator: Operator }) => {
  const [name, setName] = useState(operator.name)
  const [contact, setContact] = useState(operator.contact)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [failure, setFailure] = useState<unknown>()

  const save = () => {
    setBusy(true)
    setSaid('')
    setFailure(undefined)
    void api
      .put<Operator>('/api/admin/operator', { name, contact })
      .then((kept) => {
        setName(kept.name)
        setContact(kept.contact)
        setSaid('Saved.')
      })
      .catch(setFailure)
      .then(() => setBusy(false))
  }

  return (
    <form
      class="card form"
      aria-labelledby="operator"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <div>
        <h2 id="operator">Who runs this server</h2>
        <p class="hint">
          Shown to everyone on the <a href="/privacy">privacy policy</a> and the{' '}
          <a href="/terms">terms of use</a>.
        </p>
      </div>
      <div class="pair">
        <div class="f">
          <label for="o-name">Name</label>
          <input
            id="o-name"
            class="field"
            type="text"
            maxLength={80}
            aria-describedby="o-name-help"
            value={name}
            onInput={(event) => setName(event.currentTarget.value)}
          />
          <small id="o-name-help">A person or an organisation.</small>
        </div>
        <div class="f">
          <label for="o-contact">Contact</label>
          <input
            id="o-contact"
            class="field"
            type="text"
            maxLength={300}
            autocapitalize="none"
            spellcheck={false}
            aria-describedby="o-contact-help"
            value={contact}
            onInput={(event) => setContact(event.currentTarget.value)}
          />
          <small id="o-contact-help">
            An email address or a web address starting with https://. People write here about their data.
          </small>
        </div>
      </div>
      <Problem
        failure={failure}
        special={{
          invalid: 'The contact has to be an email address or a web address starting with https://.',
        }}
      />
      <div class="row">
        <button type="submit" class="button primary" disabled={busy}>
          Save
        </button>
        <Said>{said}</Said>
      </div>
    </form>
  )
}

export const Settings = ({ api }: Page) => {
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [])

  const operator = useLoad(() => api.get<Operator>('/api/admin/operator'), [])

  useTitle('Settings')

  return (
    <>
      <div class="crumbs">
        <h1>Settings</h1>
      </div>
      <Problem failure={operator.failure ?? info.failure} />
      {operator.data === undefined ? null : <OperatorForm api={api} operator={operator.data} />}
      {info.data === undefined ? null : (
        <section class="card form" aria-labelledby="about">
          <div>
            <h2 id="about">About this server</h2>
            <p class="hint">These are decided where the server is started, so they cannot be changed here.</p>
          </div>
          <dl class="facts roomy">
            <dt>Public address</dt>
            <dd>
              <code class="mono">{info.data.public_url}</code>
            </dd>
            <dt>Version</dt>
            <dd>
              <code class="mono">{info.data.build}</code>
            </dd>
            <dt>Email notices</dt>
            <dd>
              {info.data.mail ? (
                'Set up. Site owners get the notices chosen for each site.'
              ) : (
                <>
                  Not set up. Set <code class="mono">SMTP_URL</code> to send notices to site owners.
                </>
              )}
            </dd>
            <dt>Pictures stored</dt>
            <dd>
              {info.data.image_count === 0
                ? 'None'
                : `${countOf(info.data.image_count, 'picture', 'pictures')}, ${sizeOf(info.data.image_bytes)}`}
            </dd>
            <dt>Database size</dt>
            <dd>{sizeOf(info.data.database_bytes)}</dd>
            <dt>Source code</dt>
            <dd>
              <a href={info.data.source_url}>{info.data.source_url}</a>
              <div class="meta">
                Oratorium is free software under the GNU Affero General Public License. Anyone who uses this
                server may have the source of the version it runs.
              </div>
            </dd>
          </dl>
        </section>
      )}
    </>
  )
}
