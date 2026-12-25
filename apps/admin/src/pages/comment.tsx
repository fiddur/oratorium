import type { ModerationComment, ModerationList, Person } from '@oratorium/shared'

import { useEffect, useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Move } from '../moves.ts'
import type { Page, Shared } from '../shared.ts'

import { isApiError } from '../api.ts'
import { BlockForm } from '../block.tsx'
import { useLoad, useTitle } from '../hooks.ts'
import { makeMove, movesFor } from '../moves.ts'
import { Avatar, Problem, Said, StatusChip, When } from '../parts.tsx'
import { dayOf, hostOf, whenOf } from '../text.ts'

const versionsOf = (comment: ModerationComment): string =>
  comment.edited_at === null
    ? 'One version, never edited.'
    : `${comment.version_count} versions, last edited ${whenOf(comment.edited_at).toLowerCase()}.`

const pageName = (comment: ModerationComment): string =>
  comment.page.title === '' ? hostOf(comment.page.url) : comment.page.title

interface BodyProps {
  comment: ModerationComment
  busy: boolean
  act: (move: Move) => void
}

const Body = ({ comment, busy, act }: BodyProps) => (
  <section class="card" aria-label="The comment">
    <div class="cardhead">
      <div class="where">
        <StatusChip status={comment.status} />
        <span>
          <When at={comment.created_at} /> on <a href={comment.page.url}>{pageName(comment)}</a> ·{' '}
          {comment.site.name}
        </span>
      </div>
      <div class="row">
        {movesFor(comment.status).map((move) => (
          <button
            key={move.label}
            type="button"
            class={move.main ? 'button primary' : 'button'}
            disabled={busy}
            onClick={() => act(move)}
          >
            {move.label}
          </button>
        ))}
      </div>
    </div>
    <div class="prose" dangerouslySetInnerHTML={{ __html: comment.html }} />
    <p class="hint">
      {comment.parent_id === null ? 'Top-level comment.' : 'A reply to another comment.'}{' '}
      {comment.rating !== null && `Rated ${comment.rating} of 5 stars. `}
      {versionsOf(comment)}
    </p>
  </section>
)

interface OthersProps {
  comment: ModerationComment
  all: ModerationComment[] | undefined
  admin: boolean
}

const Others = ({ comment, all, admin }: OthersProps) => {
  const others = (all ?? []).filter((other) => other.id !== comment.id)

  return (
    <section class="card">
      <h2>Everything by {comment.author.name}</h2>
      {all === undefined ? null : others.length === 0 ? (
        <p class="hint">
          {admin ? 'This is their only comment.' : 'This is their only comment on your sites.'}
        </p>
      ) : (
        <ul class="others">
          {others.slice(0, 5).map((other) => (
            <li key={other.id}>
              <StatusChip status={other.status} />
              <span class="grow">
                <a href={`/admin/comments/${other.id}`}>
                  {other.excerpt === '' ? 'A picture, no words.' : other.excerpt}
                </a>
                <span class="meta">
                  {' '}
                  <When at={other.created_at} /> · {other.site.name}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p class="hint">
        <a href={`/admin/?person=${encodeURIComponent(comment.author.id)}&status=all`}>
          All comments by this person
        </a>
      </p>
    </section>
  )
}

const tallyOf = (all: ModerationComment[]): string => {
  const published = all.filter((entry) => entry.status === 'visible').length
  const how =
    published === 0 ? 'none published' : published === all.length ? 'all published' : `${published} published`

  return `${all.length}, ${how}`
}

const Facts = ({ person, all }: { person: Person; all: ModerationComment[] | undefined }) => (
  <dl class="facts">
    <dt>Signs in with</dt>
    <dd>{person.providers.length === 0 ? 'Nothing any more' : person.providers.join(', ')}</dd>
    <dt>First seen</dt>
    <dd>
      <When at={person.created_at} />
    </dd>
    <dt>Comments</dt>
    <dd>{all === undefined ? person.comment_count : tallyOf(all)}</dd>
  </dl>
)

const blockedSentence = (person: Person | undefined): string =>
  person?.blocked_at == null
    ? ''
    : `Blocked ${dayOf(person.blocked_at)}${person.blocked_note === null ? '' : `: ${person.blocked_note}`}. `

interface BlockingProps {
  api: Api
  comment: ModerationComment
  person: Person | undefined
  count: number | undefined
  changed: (said: string) => void
}

const Blocking = ({ api, comment, person, count, changed }: BlockingProps) => {
  const [open, setOpen] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const { id, name, blocked } = comment.author

  if (person?.role === 'admin') {
    return <p class="hint split">{name} is an admin. Admins cannot be blocked.</p>
  }

  if (blocked) {
    return (
      <div class="stack split">
        <strong>{name} is blocked</strong>
        <p class="hint">
          {blockedSentence(person)}They can still read and sign in, but cannot post, edit or add pictures.
        </p>
        <div class="row">
          <button
            type="button"
            class="button"
            onClick={() => {
              setFailure(undefined)
              void api
                .post(`/api/admin/people/${encodeURIComponent(id)}/unblock`)
                .then(() => changed(`${name} is no longer blocked.`))
                .catch(setFailure)
            }}
          >
            Unblock
          </button>
        </div>
        <Problem failure={failure} />
      </div>
    )
  }

  return open ? (
    <div class="split">
      <BlockForm
        api={api}
        id={id}
        name={name}
        count={count}
        hide
        cancel={() => setOpen(false)}
        done={() => {
          setOpen(false)
          changed(`${name} is blocked.`)
        }}
      />
    </div>
  ) : (
    <div class="row split">
      <button type="button" class="button" onClick={() => setOpen(true)}>
        Block {name}…
      </button>
    </div>
  )
}

const personOf = async (api: Api, comment: ModerationComment): Promise<Person | undefined> => {
  const found = await api.get<Person[]>(`/api/admin/people?q=${encodeURIComponent(comment.author.name)}`)

  return found.find((person) => person.id === comment.author.id)
}

const One = ({ api, admin, counted, id }: Shared & { id: string }) => {
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const comment = useLoad(
    () => api.get<ModerationComment>(`/api/moderation/comments/${encodeURIComponent(id)}`),
    [id],
  )
  const author_id = comment.data?.author.id
  const all = useLoad(
    async () =>
      author_id === undefined
        ? undefined
        : api.get<ModerationList>(
            `/api/moderation/comments?status=all&person=${encodeURIComponent(author_id)}`,
          ),
    [author_id],
  )
  const person = useLoad(
    async () => (admin && comment.data !== undefined ? personOf(api, comment.data) : undefined),
    [author_id, admin],
  )

  useTitle(comment.data === undefined ? 'Comment' : `Comment by ${comment.data.author.name}`)

  useEffect(() => {
    if (all.data !== undefined) counted(all.data.pending_count)
  }, [all.data])

  const refresh = () => Promise.all([comment.reload(), all.reload(), person.reload()])

  const act = (move: Move) => {
    setBusy(true)
    setFailure(undefined)
    setSaid('')
    void makeMove(api, id, move)
      .then(() => setSaid(move.said))
      .catch(setFailure)
      .then(refresh)
      .then(() => setBusy(false))
  }

  if (comment.data === undefined) {
    return (
      <>
        <div class="crumbs">
          <a href="/admin/">Comments</a>
          <h1>Comment</h1>
        </div>
        {isApiError(comment.failure) && comment.failure.status === 404 ? (
          <p class="problem" role="alert">
            This comment could not be found. It may have been removed by its author.
          </p>
        ) : (
          <Problem failure={comment.failure} />
        )}
      </>
    )
  }

  const { author } = comment.data

  return (
    <>
      <div class="crumbs">
        <a href="/admin/">Comments</a>
        <h1>Comment by {author.name}</h1>
      </div>
      <Said>{said}</Said>
      <Problem failure={failure} />
      <div class="columns">
        <div class="wide stack-lg">
          <Body comment={comment.data} busy={busy} act={act} />
          <Others comment={comment.data} all={all.data?.comments} admin={admin} />
        </div>
        <aside class="card narrow" aria-label="The author">
          <div class="by center">
            <Avatar {...author} big />
            <div class="grow">
              <strong class="large">{author.name}</strong>
              {author.email === null ? null : <div class="meta wrap">{author.email}</div>}
            </div>
          </div>
          {person.data === undefined ? null : <Facts person={person.data} all={all.data?.comments} />}
          {admin ? (
            <Blocking
              api={api}
              comment={comment.data}
              person={person.data}
              count={all.data?.comments.filter((entry) => entry.status !== 'hidden').length}
              changed={(text) => {
                setSaid(text)
                void refresh()
              }}
            />
          ) : (
            <p class="hint split">
              Blocking a person is left to the Oratorium admin. Owners do not see email addresses or sign-in
              details.
            </p>
          )}
        </aside>
      </div>
    </>
  )
}

export const Comment = (props: Page & { id?: string }) => (
  <One key={props.id} {...props} id={props.id ?? ''} />
)
