import type { MailSecurity, MailSettings, MailTest, Operator, ServerInfo } from '@oratorium/shared'

import { MAIL_PORTS, mailSecurities } from '@oratorium/shared'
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

const SECURITY: Record<MailSecurity, string> = {
  tls: 'TLS from the start',
  starttls: 'STARTTLS, always',
  auto: 'STARTTLS if the server offers it',
  none: 'No encryption',
}

const SECURITY_HINTS: Record<MailSecurity, string> = {
  tls: 'Usual on port 465.',
  starttls: 'Usual on port 587. Nothing is sent unless the connection is encrypted.',
  auto: 'Without the offer, everything is sent readable, also the password.',
  none: 'Everything is sent readable, also the password. For a mail server on the same machine.',
}

interface MailDraft {
  host: string
  port: string
  security: MailSecurity
  check_certificate: boolean
  user: string
  password: string
  from_name: string
  from_address: string
}

const mailDraftOf = (mail: MailSettings): MailDraft => ({
  host: mail.host,
  port: String(mail.port),
  security: mail.security,
  check_certificate: mail.check_certificate,
  user: mail.user,
  password: '',
  from_name: mail.from_name,
  from_address: mail.from_address,
})

const sameDraft = (a: MailDraft, b: MailDraft): boolean => JSON.stringify(a) === JSON.stringify(b)

const mailBodyOf = ({ port, password, ...rest }: MailDraft) => ({
  ...rest,
  port: Number(port),
  ...(password === '' ? {} : { password }),
})

const MAIL_SPECIAL = {
  invalid: 'Something is not right. Check the server name, the port and the sender’s address.',
  password: 'Enter the password. It has to be entered again when the mail server changes.',
  user: 'Enter the user name that the password belongs to.',
  mail_off: 'There is no mail server to send with. Fill it in and save first.',
  no_email: 'Your account has no email address to send a test to. Sign in with a provider that shares one.',
}

interface MailPartProps {
  draft: MailDraft
  set: (change: Partial<MailDraft>) => void
  mail: MailSettings
}

const MailServerFields = ({ draft, set, mail }: MailPartProps) => {
  const kept = mail.has_password && draft.host.trim().toLowerCase() === mail.host.toLowerCase()

  const secure = (security: MailSecurity) =>
    set(
      draft.port === String(MAIL_PORTS[draft.security])
        ? { security, port: String(MAIL_PORTS[security]) }
        : { security },
    )

  return (
    <>
      <div class="f">
        <label for="m-host">Mail server</label>
        <input
          id="m-host"
          class="field mono"
          type="text"
          maxLength={253}
          autocapitalize="none"
          spellcheck={false}
          placeholder="smtp.example.org"
          aria-describedby="m-host-help"
          value={draft.host}
          onInput={(event) => set({ host: event.currentTarget.value })}
        />
        <small id="m-host-help">Leave empty to send no email.</small>
      </div>
      <div class="pair">
        <div class="f">
          <label for="m-security">Encryption</label>
          <select
            id="m-security"
            class="field"
            aria-describedby="m-security-help"
            value={draft.security}
            onChange={(event) => {
              const chosen = mailSecurities.find((known) => known === event.currentTarget.value)
              if (chosen !== undefined) secure(chosen)
            }}
          >
            {mailSecurities.map((security) => (
              <option key={security} value={security}>
                {SECURITY[security]}
              </option>
            ))}
          </select>
          <small id="m-security-help">{SECURITY_HINTS[draft.security]}</small>
        </div>
        <div class="f">
          <label for="m-port">Port</label>
          <input
            id="m-port"
            class="field"
            type="number"
            required
            min={1}
            max={65535}
            value={draft.port}
            onInput={(event) => set({ port: event.currentTarget.value })}
          />
        </div>
      </div>
      {draft.security === 'none' ? null : (
        <div class="f">
          <label class="option">
            <input
              type="checkbox"
              aria-describedby="m-certificate-help"
              checked={draft.check_certificate}
              onChange={(event) => set({ check_certificate: event.currentTarget.checked })}
            />
            Check the mail server’s certificate
          </label>
          <small id="m-certificate-help">
            Untick only for a mail server of your own with a certificate it made itself. Without the check,
            someone in between could read the email and the password.
          </small>
        </div>
      )}
      <div class="pair">
        <div class="f">
          <label for="m-user">User name</label>
          <input
            id="m-user"
            class="field"
            type="text"
            maxLength={300}
            autocomplete="off"
            autocapitalize="none"
            spellcheck={false}
            aria-describedby="m-user-help"
            value={draft.user}
            onInput={(event) => set({ user: event.currentTarget.value })}
          />
          <small id="m-user-help">Leave empty if the mail server asks for none.</small>
        </div>
        <div class="f">
          <label for="m-password">Password</label>
          <input
            id="m-password"
            class="field"
            type="password"
            maxLength={500}
            autocomplete="new-password"
            placeholder={kept ? 'Saved. Leave empty to keep it.' : ''}
            aria-describedby="m-password-help"
            value={draft.password}
            onInput={(event) => set({ password: event.currentTarget.value })}
          />
          <small id="m-password-help">Cannot be read back.</small>
        </div>
      </div>
    </>
  )
}

const MailSenderFields = ({ draft, set, mail }: MailPartProps) => (
  <div class="pair">
    <div class="f">
      <label for="m-from-name">Sender’s name</label>
      <input
        id="m-from-name"
        class="field"
        type="text"
        maxLength={80}
        placeholder={mail.usual_from.name}
        value={draft.from_name}
        onInput={(event) => set({ from_name: event.currentTarget.value })}
      />
    </div>
    <div class="f">
      <label for="m-from-address">Sender’s address</label>
      <input
        id="m-from-address"
        class="field"
        type="text"
        inputMode="email"
        maxLength={200}
        autocapitalize="none"
        spellcheck={false}
        placeholder={mail.usual_from.address}
        aria-describedby="m-from-help"
        value={draft.from_address}
        onInput={(event) => set({ from_address: event.currentTarget.value })}
      />
      <small id="m-from-help">Many mail servers only accept an address of your own there.</small>
    </div>
  </div>
)

const MailForm = ({ api, given }: { api: Api; given: MailSettings }) => {
  const [mail, setMail] = useState(given)
  const [draft, setDraft] = useState(() => mailDraftOf(given))
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const [failure, setFailure] = useState<unknown>()
  const set = (change: Partial<MailDraft>) => setDraft((was) => ({ ...was, ...change }))
  const saved = sameDraft(draft, mailDraftOf(mail))

  const run = (work: () => Promise<void>, now = '') => {
    setBusy(true)
    setSaid(now)
    setFailure(undefined)
    void work()
      .catch((caught: unknown) => {
        setSaid('')
        setFailure(caught)
      })
      .then(() => setBusy(false))
  }

  const save = () =>
    run(async () => {
      const kept = await api.put<MailSettings>('/api/admin/mail', mailBodyOf(draft))
      setMail(kept)
      setDraft(mailDraftOf(kept))
      setSaid(kept.host === '' ? 'Saved. No email is sent.' : 'Saved. Send a test to see that it works.')
    })

  const test = () =>
    run(async () => {
      const { sent_to, problem } = await api.post<MailTest>('/api/admin/mail/test')
      setSaid(problem === null ? `The mail server accepted a test to ${sent_to}. Look for it there.` : '')
      if (problem !== null) setFailure(`The test could not be sent: ${problem}`)
    }, 'Sending…')

  return (
    <form
      class="card form"
      aria-labelledby="mail"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <div>
        <h2 id="mail">Email</h2>
        <p class="hint">
          The mail server that sends site owners notices about comments. What they are told about is chosen
          for each <a href="/admin/sites">site</a>.
        </p>
      </div>
      <MailServerFields draft={draft} set={set} mail={mail} />
      <MailSenderFields draft={draft} set={set} mail={mail} />
      <Problem failure={failure} special={MAIL_SPECIAL} />
      <div class="row">
        <button type="submit" class="button primary" disabled={busy}>
          Save
        </button>
        <button
          type="button"
          class="button"
          disabled={busy || !saved || mail.host === ''}
          title={saved && mail.host !== '' ? undefined : 'Fill in the mail server and save first.'}
          onClick={test}
        >
          Send a test
        </button>
        <Said>{said}</Said>
      </div>
    </form>
  )
}

export const Settings = ({ api }: Page) => {
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [])

  const operator = useLoad(() => api.get<Operator>('/api/admin/operator'), [])

  const mail = useLoad(() => api.get<MailSettings>('/api/admin/mail'), [])

  useTitle('Settings')

  return (
    <>
      <div class="crumbs">
        <h1>Settings</h1>
      </div>
      <Problem failure={operator.failure ?? mail.failure ?? info.failure} />
      {operator.data === undefined ? null : <OperatorForm api={api} operator={operator.data} />}
      {mail.data === undefined ? null : <MailForm api={api} given={mail.data} />}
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
