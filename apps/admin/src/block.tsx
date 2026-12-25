import { useState } from 'preact/hooks'

import type { Api } from './api.ts'

import { Problem } from './parts.tsx'

export interface BlockFormProps {
  api: Api
  id: string
  name: string
  count?: number | undefined
  hide: boolean
  done: () => void
  cancel: () => void
}

const hideLabel = (count: number | undefined): string =>
  count === undefined || count === 0
    ? 'Also hide their comments'
    : `Also hide their ${count} ${count === 1 ? 'comment' : 'comments'}`

export const BlockForm = ({ api, id, name, count, hide, done, cancel }: BlockFormProps) => {
  const [note, setNote] = useState('')
  const [hide_comments, setHide] = useState(hide)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()

  return (
    <form
      class="stack"
      onSubmit={(event) => {
        event.preventDefault()
        setBusy(true)
        setFailure(undefined)
        void api
          .post(`/api/admin/people/${encodeURIComponent(id)}/block`, { note, hide_comments })
          .then(done)
          .catch((caught: unknown) => {
            setFailure(caught)
            setBusy(false)
          })
      }}
    >
      <strong>Block {name}?</strong>
      <p class="hint">
        A blocked person can still read and sign in, but cannot post, edit or add pictures on any site. You
        can undo it under People.
      </p>
      <label class="option">
        <input
          type="checkbox"
          checked={hide_comments}
          onChange={(event) => setHide(event.currentTarget.checked)}
        />
        {hideLabel(count)}
      </label>
      <div class="f">
        <label for={`note-${id}`}>Note for yourself</label>
        <input
          id={`note-${id}`}
          class="field slim"
          type="text"
          maxLength={500}
          placeholder="Why, in a few words"
          value={note}
          onInput={(event) => setNote(event.currentTarget.value)}
        />
      </div>
      <div class="row">
        <button type="submit" class="button danger" disabled={busy}>
          Block
        </button>
        <button type="button" class="button" onClick={cancel}>
          Cancel
        </button>
      </div>
      <Problem failure={failure} />
    </form>
  )
}
