import type { Person, Site } from '@oratorium/shared'

import { useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Page } from '../shared.ts'

import { BlockForm } from '../block.tsx'
import { useLater, useLoad, useTitle } from '../hooks.ts'
import { Avatar, Problem, Said, Segments, When } from '../parts.tsx'
import { dayOf } from '../text.ts'

type Show = 'everyone' | 'blocked' | 'staff'

const shows = (person: Person, show: Show): boolean =>
  show === 'everyone' ||
  (show === 'blocked' ? person.blocked_at !== null : person.role === 'admin' || person.owner_of.length > 0)

interface RowProps {
  api: Api
  person: Person
  mine: boolean
  names: Map<string, string>
  open: boolean
  toggle: (open: boolean) => void
  run: (action: () => Promise<unknown>, said: string) => void
}

const Role = ({ person, names }: Pick<RowProps, 'person' | 'names'>) => (
  <>
    {person.role === 'admin' ? <strong>Admin</strong> : 'Commenter'}
    {person.owner_of.length === 0 ? null : (
      <div class="meta">Owner of {person.owner_of.map((id) => names.get(id) ?? id).join(', ')}</div>
    )}
    {person.blocked_at === null ? null : (
      <div class="meta">
        Blocked {dayOf(person.blocked_at)}
        {person.blocked_note === null ? '' : `: ${person.blocked_note}`}
      </div>
    )}
  </>
)

const Actions = ({ api, person, mine, open, toggle, run }: Omit<RowProps, 'names'>) => {
  const at = `/api/admin/people/${encodeURIComponent(person.id)}`
  const role = (to: 'admin' | 'user', said: string) => run(() => api.put(`${at}/role`, { role: to }), said)

  if (mine) return <span class="meta">This is you</span>

  if (person.role === 'admin') {
    return (
      <button
        type="button"
        class="button tiny"
        onClick={() => role('user', `${person.name} is no longer an admin.`)}
      >
        Remove admin
      </button>
    )
  }

  return (
    <>
      {person.blocked_at === null ? (
        <button type="button" class="button tiny" aria-expanded={open} onClick={() => toggle(!open)}>
          Block…
        </button>
      ) : (
        <button
          type="button"
          class="button tiny"
          onClick={() => run(() => api.post(`${at}/unblock`), `${person.name} is no longer blocked.`)}
        >
          Unblock
        </button>
      )}
      <button
        type="button"
        class="button tiny"
        onClick={() => {
          if (confirm(`Make ${person.name} an admin? Admins can change everything here.`)) {
            role('admin', `${person.name} is now an admin.`)
          }
        }}
      >
        Make admin
      </button>
    </>
  )
}

const Row = (props: RowProps) => {
  const { api, person, mine, names, open, toggle, run } = props

  return (
    <>
      <tr>
        <td>
          <div class="by center">
            <Avatar {...person} blocked={person.blocked_at !== null} />
            <div class="grow">
              <strong>{person.name}</strong>
              {person.email === null ? null : <div class="meta wrap">{person.email}</div>}
            </div>
          </div>
        </td>
        <td>
          {person.providers.length === 0 ? (
            <span class="quiet">Nothing any more</span>
          ) : (
            person.providers.join(', ')
          )}
        </td>
        <td>
          {person.comment_count === 0 ? (
            '0'
          ) : (
            <a
              href={`/admin/?person=${encodeURIComponent(person.id)}&status=all`}
              aria-label={`${person.comment_count} comments by ${person.name}`}
            >
              {person.comment_count}
            </a>
          )}
        </td>
        <td>{person.last_seen_at === null ? 'Never' : <When at={person.last_seen_at} />}</td>
        <td>
          <Role person={person} names={names} />
        </td>
        <td>
          {person.blocked_at === null ? (
            <span class="chip line">Active</span>
          ) : (
            <span class="chip dark">Blocked</span>
          )}
        </td>
        <td>
          <div class="acts wrap">
            <Actions api={api} person={person} mine={mine} open={open} toggle={toggle} run={run} />
          </div>
        </td>
      </tr>
      {open ? (
        <tr class="sub">
          <td colSpan={7}>
            <BlockForm
              api={api}
              id={person.id}
              name={person.name}
              count={person.comment_count}
              hide={false}
              cancel={() => toggle(false)}
              done={() => {
                toggle(false)
                run(() => Promise.resolve(), `${person.name} is blocked.`)
              }}
            />
          </td>
        </tr>
      ) : null}
    </>
  )
}

export const People = ({ api, me }: Page) => {
  const [show, setShow] = useState<Show>('everyone')
  const [typed, setTyped] = useState('')
  const q = useLater(typed.trim(), 250)
  const [open, setOpen] = useState('')
  const [said, setSaid] = useState('')
  const [failure, setFailure] = useState<unknown>()
  const people = useLoad(() => api.get<Person[]>(`/api/admin/people?q=${encodeURIComponent(q)}`), [q])
  const sites = useLoad(() => api.get<Site[]>('/api/admin/sites'), [])
  const names = new Map((sites.data ?? []).map((site) => [site.id, site.name]))
  const blocked = (people.data ?? []).filter((person) => person.blocked_at !== null).length
  const listed = (people.data ?? []).filter((person) => shows(person, show))

  useTitle('People')

  const run = (action: () => Promise<unknown>, text: string) => {
    setFailure(undefined)
    setSaid('')
    void action()
      .then(() => setSaid(text))
      .catch(setFailure)
      .then(people.reload)
  }

  return (
    <>
      <h1>People</h1>
      <div class="bar">
        <Segments
          label="Show"
          options={[
            { value: 'everyone', label: 'Everyone' },
            { value: 'blocked', label: blocked === 0 ? 'Blocked' : `Blocked · ${blocked}` },
            { value: 'staff', label: 'Admins and owners' },
          ]}
          value={show}
          pick={setShow}
        />
        <input
          type="search"
          aria-label="Search people"
          placeholder="Search by name or email"
          class="field slim search wider"
          value={typed}
          onInput={(event) => setTyped(event.currentTarget.value)}
        />
      </div>
      <Said>{said}</Said>
      <Problem failure={failure ?? people.failure} />
      {people.data === undefined ? null : listed.length === 0 ? (
        <p class="empty">
          {q === '' && show === 'everyone' ? 'No one has signed in yet.' : 'No one matches.'}
        </p>
      ) : (
        <div class="scroll" aria-busy={people.loading}>
          <table class="table people">
            <thead>
              <tr>
                <th scope="col" style="width: 21%">
                  Person
                </th>
                <th scope="col" style="width: 12%">
                  Signs in with
                </th>
                <th scope="col" style="width: 8%">
                  Comments
                </th>
                <th scope="col" style="width: 10%">
                  Last seen
                </th>
                <th scope="col" style="width: 17%">
                  Role
                </th>
                <th scope="col" style="width: 9%">
                  Status
                </th>
                <th scope="col" style="width: 23%">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {listed.map((person) => (
                <Row
                  key={person.id}
                  api={api}
                  person={person}
                  mine={person.id === me.id}
                  names={names}
                  open={open === person.id}
                  toggle={(next) => setOpen(next ? person.id : '')}
                  run={run}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p class="foot">
        Blocking works across all sites: the person can still read and sign in, but cannot post, edit or add
        pictures. Email addresses are shown here only, never to readers or site owners. Owners are chosen per
        site, under Sites.
      </p>
    </>
  )
}
