import type { ModerationComment, ModerationList } from '@oratorium/shared'

import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import type { Move } from '../moves.ts'
import type { Page } from '../shared.ts'

import { useLater, useLoad, useTitle } from '../hooks.ts'
import { makeMove, movesFor, searchOf } from '../moves.ts'
import {
  Avatar,
  CheckIcon,
  HideIcon,
  Problem,
  Said,
  Segments,
  ShowIcon,
  StatusChip,
  When,
} from '../parts.tsx'
import { editedOf, hostOf } from '../text.ts'

const TABS = [
  { value: 'pending', label: 'Waiting for approval' },
  { value: 'hidden', label: 'Hidden' },
  { value: 'visible', label: 'Published' },
  { value: 'all', label: 'All' },
] as const

type Tab = (typeof TABS)[number]['value']

interface Filter {
  status: Tab
  site: string
  person: string
  q: string
}

const EMPTY: Record<Tab, string> = {
  pending: 'Nothing is waiting for approval.',
  hidden: 'No comments are hidden.',
  visible: 'No comments are published yet.',
  all: 'No comments yet.',
}

const pageSearch = (filter: Filter): string =>
  searchOf({ ...filter, status: filter.status === 'pending' ? '' : filter.status })

const useFilter = () => {
  const { query, route } = useLocation()
  const filter: Filter = {
    status: TABS.find((tab) => tab.value === query.status)?.value ?? 'pending',
    site: query.site ?? '',
    person: query.person ?? '',
    q: query.q ?? '',
  }
  const go = (change: Partial<Filter>, replace = false) =>
    route(`/admin/${pageSearch({ ...filter, ...change })}`, replace)

  return { filter, go }
}

const iconFor = (move: Move) =>
  move.label === 'Approve' ? <CheckIcon /> : move.label === 'Hide' ? <HideIcon /> : <ShowIcon />

const metaOf = (comment: ModerationComment): string =>
  [
    comment.author.email,
    comment.author.blocked ? 'blocked' : null,
    comment.parent_id === null ? null : 'reply',
    comment.rating === null ? null : `${comment.rating} of 5 stars`,
    editedOf(comment.version_count),
  ]
    .filter((part) => part !== null && part !== undefined)
    .join(' · ')

interface RowProps {
  comment: ModerationComment
  busy: boolean
  act: (comment: ModerationComment, move: Move) => void
}

const Row = ({ comment, busy, act }: RowProps) => (
  <tr>
    <td>
      <div class="by">
        <Avatar {...comment.author} />
        <div class={comment.author.blocked ? 'grow quiet' : 'grow'}>
          <div class="byline">
            <a class="name" href={`/admin/comments/${comment.id}`}>
              {comment.author.name}
            </a>
            <span class="meta">{metaOf(comment)}</span>
          </div>
          <div class="excerpt">{comment.excerpt === '' ? 'A picture, no words.' : comment.excerpt}</div>
        </div>
      </div>
    </td>
    <td>
      <a href={comment.page.url}>
        {comment.page.title === '' ? hostOf(comment.page.url) : comment.page.title}
      </a>
      <div class="meta">{comment.site.name}</div>
    </td>
    <td>
      <When at={comment.created_at} />
    </td>
    <td>
      <StatusChip status={comment.status} />
    </td>
    <td>
      <div class="acts">
        {movesFor(comment.status).map((move) => (
          <button
            key={move.label}
            type="button"
            class="icon"
            title={move.label}
            aria-label={`${move.label}: comment by ${comment.author.name}`}
            disabled={busy}
            onClick={() => act(comment, move)}
          >
            {iconFor(move)}
          </button>
        ))}
      </div>
    </td>
  </tr>
)

const Narrowed = ({ list, filter }: { list: ModerationList | undefined; filter: Filter }) =>
  filter.person === '' ? null : (
    <p class="note">
      Only comments by <strong>{list?.comments[0]?.author.name ?? 'one person'}</strong> are listed.{' '}
      <a href={`/admin/${pageSearch({ ...filter, person: '' })}`}>List everyone's</a>
    </p>
  )

interface TableProps {
  comments: ModerationComment[]
  busy: string
  loading: boolean
  act: RowProps['act']
}

const Table = ({ comments, busy, loading, act }: TableProps) => (
  <div class="scroll" aria-busy={loading}>
    <table class="table queue">
      <thead>
        <tr>
          <th scope="col">Comment</th>
          <th scope="col">Page</th>
          <th scope="col">Posted</th>
          <th scope="col">Status</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {comments.map((comment) => (
          <Row key={comment.id} comment={comment} busy={busy === comment.id} act={act} />
        ))}
      </tbody>
    </table>
  </div>
)

const FOOT_ADMIN =
  'A name opens the comment in full, with the person’s other comments. Blocking a person is done from there.'

const FOOT_OWNER =
  'A site owner approves, hides and shows again, here or right on the page. Owners do not see email addresses or sign-in details, and blocking a person is left to the Oratorium admin.'

interface ToolsProps {
  filter: Filter
  go: (change: Partial<Filter>, replace?: boolean) => void
  list: ModerationList | undefined
}

const Tools = ({ filter, go, list }: ToolsProps) => {
  const [typed, setTyped] = useState(filter.q)
  const settled = useLater(typed, 300)
  const sent = useRef(filter.q)
  const waiting = list?.pending_count ?? 0
  const sites = list?.sites ?? []

  useEffect(() => {
    if (settled === filter.q) return

    sent.current = settled
    go({ q: settled }, true)
  }, [settled])

  useEffect(() => {
    if (filter.q !== sent.current) {
      sent.current = filter.q
      setTyped(filter.q)
    }
  }, [filter.q])

  return (
    <div class="bar">
      <Segments
        label="Status"
        options={TABS.map((tab) => ({
          value: tab.value,
          label: tab.value === 'pending' && waiting > 0 ? `${tab.label} · ${waiting}` : tab.label,
        }))}
        value={filter.status}
        pick={(status) => go({ status })}
      />
      <div class="tools">
        {sites.length > 1 ? (
          <select
            aria-label="Site"
            class="field slim"
            value={filter.site}
            onChange={(event) => go({ site: event.currentTarget.value })}
          >
            <option value="">All sites</option>
            {sites.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </select>
        ) : null}
        <input
          type="search"
          aria-label="Search comments"
          placeholder="Search comments"
          class="field slim search"
          value={typed}
          onInput={(event) => setTyped(event.currentTarget.value)}
        />
      </div>
    </div>
  )
}

const emptyOf = (filter: Filter): string =>
  filter.q === '' && filter.person === '' && filter.site === '' ? EMPTY[filter.status] : 'No comments match.'

export const Comments = ({ api, admin, owned, counted }: Page) => {
  const { filter, go } = useFilter()
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState<unknown>()
  const title = !admin && owned.length === 1 ? `Comments on ${owned[0]?.name ?? ''}` : 'Comments'
  const list = useLoad(
    () => api.get<ModerationList>(`/api/moderation/comments${searchOf({ ...filter })}`),
    [filter.status, filter.site, filter.person, filter.q],
  )

  useTitle(title)

  useEffect(() => {
    setSaid('')
    setFailure(undefined)
  }, [filter.status, filter.site, filter.person, filter.q])

  useEffect(() => {
    if (list.data !== undefined) counted(list.data.pending_count)
  }, [list.data])

  const act = (comment: ModerationComment, move: Move) => {
    setBusy(comment.id)
    setFailure(undefined)
    setSaid('')
    void makeMove(api, comment.id, move)
      .then(() => setSaid(move.said))
      .catch(setFailure)
      .then(list.reload)
      .then(() => setBusy(''))
  }

  return (
    <>
      <h1>{title}</h1>
      <Tools filter={filter} go={go} list={list.data} />
      <Narrowed list={list.data} filter={filter} />
      <Said>{said}</Said>
      <Problem failure={failure ?? list.failure} />
      {list.data === undefined ? null : list.data.comments.length === 0 ? (
        <p class="empty">{emptyOf(filter)}</p>
      ) : (
        <Table comments={list.data.comments} busy={busy} loading={list.loading} act={act} />
      )}
      <p class="foot">{admin ? FOOT_ADMIN : FOOT_OWNER}</p>
    </>
  )
}
