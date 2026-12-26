import type { PushChoice, PushOverview } from '@oratorium/shared'

import { useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Routed } from '../shared.ts'

import { useLoad, useTitle } from '../hooks.ts'
import { Problem, Said, When } from '../parts.tsx'
import { hostOf } from '../text.ts'

const SPECIAL = { rate: 'That was quick. Wait a while and try again.' }

const KINDS: { name: keyof PushChoice; label: string; owner?: boolean }[] = [
  { name: 'replies', label: 'Replies in threads you started or wrote in' },
  { name: 'pages', label: 'New comments on pages you follow or have commented on' },
  {
    name: 'sites',
    label: 'Every comment on the sites you own, also those waiting for approval',
    owner: true,
  },
]

export const Notifications = ({ api }: Routed & { api: Api }) => {
  const loaded = useLoad(() => api.get<PushOverview>('/api/push'), [])
  const [changed, setChanged] = useState<PushOverview>()
  const [failure, setFailure] = useState<unknown>()
  const [said, setSaid] = useState('')
  const seen = changed ?? loaded.data

  useTitle('Notifications')

  const run = (action: () => Promise<PushOverview | undefined>, done: string) => {
    setFailure(undefined)
    setSaid('')
    void action()
      .then((answer) => {
        if (answer !== undefined) setChanged(answer)
        setSaid(done)
      })
      .catch(setFailure)
  }

  const turnOn = () => {
    setFailure(undefined)
    void api
      .post<{ ticket: string }>('/api/push/tickets', { site_id: null })
      .then(({ ticket }) => location.assign(`/push?ticket=${encodeURIComponent(ticket)}`))
      .catch(setFailure)
  }

  return (
    <>
      <div class="crumbs">
        <h1>Notifications</h1>
        <p class="lead">
          Push notifications about comments. Tapping one opens the page the comment is on, or the approval
          page when it is waiting.
        </p>
      </div>
      <Problem failure={failure ?? loaded.failure} special={SPECIAL} />
      <Said>{said}</Said>
      {seen === undefined ? null : (
        <>
          <section class="card form" aria-labelledby="devices">
            <h2 id="devices">Your devices</h2>
            {seen.devices.length === 0 ? (
              <p class="quiet">Notifications are not on anywhere yet.</p>
            ) : (
              seen.devices.map((device) => (
                <div class="bar" key={device.id}>
                  <div>
                    {device.label}
                    <div class="meta">
                      {device.site_name ?? 'All sites'} · <When at={device.created_at} />
                    </div>
                  </div>
                  <button
                    type="button"
                    class="button tiny"
                    onClick={() =>
                      run(
                        () => api.remove(`/api/push/devices/${encodeURIComponent(device.id)}`),
                        `Turned off for ${device.label}.`,
                      )
                    }
                  >
                    Turn off
                  </button>
                </div>
              ))
            )}
            <div class="tools">
              <button type="button" class="button primary" onClick={turnOn}>
                Turn on for this device
              </button>
              {seen.devices.length === 0 ? null : (
                <button
                  type="button"
                  class="button"
                  onClick={() =>
                    run(
                      () => api.post('/api/push/test').then(() => undefined),
                      'A test notification is on its way.',
                    )
                  }
                >
                  Send a test
                </button>
              )}
            </div>
            <p class="hint">
              Turned on here it covers every site on this server; turned on beside a page's comments it covers
              that site. Signing out where you turned it on turns it off.
            </p>
          </section>
          <section class="card form" aria-labelledby="choice">
            <h2 id="choice">What you are told about</h2>
            {KINDS.filter((kind) => kind.owner !== true || seen.owns_site).map((kind) => (
              <label class="option" key={kind.name}>
                <input
                  type="checkbox"
                  checked={seen.choice[kind.name]}
                  onChange={(event) => {
                    const choice = { ...seen.choice, [kind.name]: event.currentTarget.checked }
                    run(() => api.put('/api/push/choice', choice), 'Saved.')
                  }}
                />
                {kind.label}
              </label>
            ))}
          </section>
          <section class="card form" aria-labelledby="pages">
            <h2 id="pages">Pages you follow</h2>
            {seen.follows.length === 0 ? (
              <p class="quiet">
                None. You follow a page when you comment on it, or with “Follow this page” by its comments.
              </p>
            ) : (
              seen.follows.map((page) => (
                <div class="bar" key={page.id}>
                  <div class="wrap">
                    <a href={page.url}>{page.title || hostOf(page.url)}</a>
                    <div class="meta">{page.site_name}</div>
                  </div>
                  <button
                    type="button"
                    class="button tiny"
                    onClick={() =>
                      run(
                        () => api.remove(`/api/push/follows/${encodeURIComponent(page.id)}`),
                        `You no longer follow ${page.title || hostOf(page.url)}.`,
                      )
                    }
                  >
                    Stop following
                  </button>
                </div>
              ))
            )}
          </section>
        </>
      )}
    </>
  )
}
