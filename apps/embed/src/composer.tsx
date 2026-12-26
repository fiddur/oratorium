import type { Comment, Me, Thread } from '@oratorium/shared'
import type { JSX } from 'preact'

import { MARKDOWN_MAX } from '@oratorium/shared'
import { useEffect, useId, useRef, useState } from 'preact/hooks'

import type { Result } from './api.ts'
import type { PageInfo, Shared } from './context.ts'
import type { Edit } from './editor.ts'
import type { Strings } from './strings.ts'

import { useShared } from './context.ts'
import { insert, link, picturesIn, prefixLines, shrink, wrap } from './editor.ts'
import { Avatar } from './parts.tsx'

interface Props {
  parent?: Comment | undefined
  mention?: string | undefined
  editing?: Comment | undefined
  onDone: () => void
  onCancel?: (() => void) | undefined
  focus?: boolean
}

const ICONS: Record<string, string> = {
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  quote: 'M5 6v12M10 8h9M10 12h9M10 16h6',
  code: 'm8 8-4 4 4 4M16 8l4 4-4 4',
  picture: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 10h.01M21 16l-5-5L5 20',
}

const Icon = ({ name }: { name: string }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={ICONS[name] ?? ''} />
  </svg>
)

const messageFor = (t: Strings, error: string, status: number): string => {
  if (error === 'rate') return t.error_rate
  if (error === 'blocked') return t.error_blocked
  if (error === 'full') return t.error_full
  if (error === 'quota') return t.error_quota
  if (error === 'unsupported') return t.error_picture
  if (status === 401) return t.error_sign_in
  if (status === 413) return t.error_large

  return t.error_generic
}

const readDraft = (key: string): string => {
  try {
    return sessionStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

const writeDraft = (key: string, text: string): void => {
  try {
    if (text === '') sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, text)
  } catch {
    return
  }
}

type Apply = (edit: (value: string, start: number, end: number) => Edit) => void

interface Tool {
  name: string
  label: string
  face: JSX.Element | string
  act: () => void
}

const toolsFor = (t: Strings, apply: Apply, pick: () => void): Tool[] => [
  {
    name: 'bold',
    label: t.bold,
    face: 'B',
    act: () => apply((value, start, end) => wrap(value, start, end, '**', 'bold')),
  },
  {
    name: 'italic',
    label: t.italic,
    face: 'I',
    act: () => apply((value, start, end) => wrap(value, start, end, '*', 'italic')),
  },
  { name: 'link', label: t.link, face: <Icon name="link" />, act: () => apply(link) },
  {
    name: 'list',
    label: t.list,
    face: <Icon name="list" />,
    act: () => apply((value, start, end) => prefixLines(value, start, end, '- ')),
  },
  {
    name: 'quote',
    label: t.quote,
    face: <Icon name="quote" />,
    act: () => apply((value, start, end) => prefixLines(value, start, end, '> ')),
  },
  {
    name: 'code',
    label: t.code,
    face: <Icon name="code" />,
    act: () => apply((value, start, end) => wrap(value, start, end, '`', 'code')),
  },
  { name: 'picture', label: t.picture, face: <Icon name="picture" />, act: pick },
]

type Tab = 'write' | 'preview'

const Bar = ({ tab, onTab, tools }: { tab: Tab; onTab: (tab: Tab) => void; tools: Tool[] }) => {
  const { t } = useShared()
  const other: Tab = tab === 'write' ? 'preview' : 'write'

  return (
    <div class="bar">
      <div
        role="tablist"
        aria-label={t.tabs}
        class="tabs"
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') onTab(other)
        }}
      >
        {(['write', 'preview'] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => onTab(name)}
          >
            {name === 'write' ? t.tab_write : t.tab_preview}
          </button>
        ))}
      </div>
      {tab === 'write' && (
        <div class="tools">
          {tools.map((tool) => (
            <button
              key={tool.name}
              class={`tb ${tool.name}`}
              type="button"
              aria-label={tool.label}
              title={tool.label}
              onClick={tool.act}
            >
              {tool.face}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const Linked = ({ me }: { me: Me }) => {
  const { api, t, thread, signIn, reload } = useShared()
  const offered = thread.providers.find((provider) => provider.kind === 'mastodon')

  if (me.fediverse !== null) {
    return (
      <button
        class="lk"
        type="button"
        onClick={() => void api.call('/api/me/fediverse', { method: 'DELETE' }).then(reload)}
      >
        {t.disconnect(me.fediverse.handle)}
      </button>
    )
  }

  return offered === undefined ? null : (
    <button class="lk" type="button" onClick={() => signIn(offered.id, true)}>
      {t.connect(offered.label)}
    </button>
  )
}

const SHARE_KEY = 'oratorium-share'

const useShare = () => {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(SHARE_KEY) !== '0'
    } catch {
      return true
    }
  })

  const choose = (value: boolean): void => {
    setOn(value)
    try {
      if (value) localStorage.removeItem(SHARE_KEY)
      else localStorage.setItem(SHARE_KEY, '0')
    } catch {
      return
    }
  }

  return { on, choose }
}

const sharesAs = (thread: Thread, { editing, parent }: Props): string | undefined =>
  editing !== undefined || (parent !== undefined && parent.fediverse_url === null)
    ? undefined
    : thread.me?.fediverse?.handle

interface ShareProps {
  handle: string | undefined
  on: boolean
  onChoose: (value: boolean) => void
}

const Share = ({ handle, on, onChoose }: ShareProps) => {
  const { t } = useShared()

  return handle === undefined ? null : (
    <label class="share">
      <input type="checkbox" checked={on} onChange={(event) => onChoose(event.currentTarget.checked)} />
      {t.share(handle)}
    </label>
  )
}

const Who = ({ me }: { me: Me }) => {
  const { api, t, signOut, reload } = useShared()
  const [naming, setNaming] = useState<string | undefined>()

  const rename = async (): Promise<void> => {
    const display_name = naming?.trim() ?? ''
    if (display_name !== '') await api.call('/api/me', { method: 'PUT', json: { display_name } })
    setNaming(undefined)
    await reload()
  }

  return (
    <div class="who">
      <Avatar name={me.name} url={me.avatar_url} size={24} />
      {naming === undefined ? (
        <>
          <span>
            {t.as} <strong>{me.name}</strong>
          </span>
          <button class="lk" type="button" onClick={() => setNaming(me.name)}>
            {t.change_name}
          </button>
          <Linked me={me} />
          <button class="lk" type="button" onClick={signOut}>
            {t.sign_out}
          </button>
        </>
      ) : (
        <form
          class="rename"
          onSubmit={(event) => {
            event.preventDefault()
            void rename()
          }}
        >
          <input
            aria-label={t.name_label}
            value={naming}
            maxLength={60}
            onInput={(event) => setNaming(event.currentTarget.value)}
          />
          <button class="lk" type="submit">
            {t.save}
          </button>
          <button class="lk" type="button" onClick={() => setNaming(undefined)}>
            {t.cancel}
          </button>
        </form>
      )}
    </div>
  )
}

const signInLine = (t: Strings, signing: Shared['signing'], offered: number): string => {
  if (signing === 'waiting') return t.signing_in
  if (signing === 'blocked') return t.popup_blocked
  if (signing === 'failed') return t.sign_in_failed

  return offered === 0 ? t.no_providers : t.sign_in_hint
}

const SignIn = ({ onCancel }: { onCancel: (() => void) | undefined }) => {
  const { api, t, thread, signIn, signing } = useShared()

  return (
    <div class="signin">
      <p class="quiet">{signInLine(t, signing, thread.providers.length)}</p>
      <div class="providers">
        {thread.providers.map((provider) => (
          <button key={provider.id} class="idp" type="button" onClick={() => signIn(provider.id)}>
            <span class="ic" aria-hidden="true">
              {provider.label.slice(0, 1)}
            </span>
            {provider.label}
          </button>
        ))}
        {onCancel !== undefined && (
          <button class="lk" type="button" onClick={onCancel}>
            {t.cancel}
          </button>
        )}
      </div>
      {thread.providers.length > 0 && (
        <p class="quiet small">
          {t.agree}{' '}
          <a href={`${api.server}/terms`} target="_blank" rel="noopener">
            {t.terms}
          </a>
          .{' '}
          <a href={`${api.server}/privacy`} target="_blank" rel="noopener">
            {t.privacy}
          </a>
        </p>
      )}
    </div>
  )
}

const Preview = ({ html }: { html: string | undefined }) => {
  const { t } = useShared()

  return (
    <div class="preview body" aria-live="polite">
      {html === undefined ? (
        <p class="quiet">…</p>
      ) : html === '' ? (
        <p class="quiet">{t.nothing_to_preview}</p>
      ) : (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  )
}

const useDraft = (key: string, start: string) => {
  const [text, setText] = useState(() => readDraft(key) || start)
  const latest = useRef(text)

  const change = (value: string): void => {
    latest.current = value
    setText(value)
    writeDraft(key, value)
  }

  return { text, latest, change }
}

interface Uploads {
  latest: { current: string }
  change: (value: string) => void
  cursor: () => number
  onProblem: (message: string | undefined) => void
}

const useUploads = ({ latest, change, cursor, onProblem }: Uploads) => {
  const { api, t } = useShared()
  const [sending, setSending] = useState(0)

  const line = useRef<Promise<void>>(Promise.resolve())

  const send = async (file: File, mark: string): Promise<void> => {
    const answered = await api.call<{ path: string }>('/api/images', {
      method: 'POST',
      blob: await shrink(file),
    })
    setSending((count) => count - 1)

    if ('error' in answered) {
      change(latest.current.replace(`${mark}\n`, '').replace(mark, ''))
      onProblem(messageFor(t, answered.error, answered.status))
    } else {
      change(latest.current.replace(mark, `![](${answered.data.path})`))
    }
  }

  const add = (files: File[]): void => {
    onProblem(undefined)
    const at = cursor()
    const marks = files.map((file) => `![${t.uploading(file.name || 'picture')}]()`)
    marks.toReversed().forEach((mark) => change(insert(latest.current, at, mark).text))
    setSending((count) => count + files.length)
    files.forEach((file, index) => {
      line.current = line.current.then(() => send(file, marks[index] ?? ''))
    })
  }

  return { sending, add }
}

interface RateProps {
  offered: boolean
  rating: number | null
  onRate: (rating: number | null) => void
}

const ratesStars = (thread: Thread, { editing, parent }: Props): boolean =>
  thread.ratings && (editing === undefined ? parent === undefined : editing.parent_id === null)

const Rate = ({ offered, rating, onRate }: RateProps) => {
  const { t, thread } = useShared()
  const name = useId()
  if (!offered || thread.me === null) return null

  return (
    <fieldset class="rate">
      <legend>{t.rating}</legend>
      {[1, 2, 3, 4, 5].map((value) => (
        <label key={value} class={rating !== null && value <= rating ? 'star on' : 'star'}>
          <input
            type="radio"
            name={name}
            aria-label={t.stars(value)}
            checked={rating === value}
            onChange={() => onRate(value)}
          />
          <span aria-hidden="true">{rating !== null && value <= rating ? '★' : '☆'}</span>
        </label>
      ))}
      <label class="none">
        <input type="radio" name={name} checked={rating === null} onChange={() => onRate(null)} />
        {t.no_rating}
      </label>
    </fieldset>
  )
}

const starsKey = (key: string): string => `${key}:stars`

const readStars = (key: string): number | null => {
  const kept = Number(readDraft(starsKey(key)))

  return Number.isInteger(kept) && kept >= 1 && kept <= 5 ? kept : null
}

const useStars = (key: string, editing: Comment | undefined) => {
  const [rating, setRating] = useState(() => (editing === undefined ? readStars(key) : editing.rating))

  const rate = (value: number | null): void => {
    setRating(value)
    if (editing === undefined) writeDraft(starsKey(key), value === null ? '' : String(value))
  }

  return { rating, rate }
}

const startOf = ({ editing, mention }: Props): string =>
  editing?.markdown ?? (mention === undefined ? '' : `@${mention} `)

const submitLabel = (t: Strings, { editing, parent }: Props): string => {
  if (editing !== undefined) return t.save

  return parent === undefined ? t.submit : t.reply
}

const draftKey = (page: PageInfo, { parent, editing }: Props): string =>
  `oratorium-draft:${page.site}:${page.key}:${parent?.id ?? ''}:${editing?.id ?? ''}`

const Heading = ({ parent, mention, editing }: Props) => {
  const { t, thread } = useShared()

  if (editing !== undefined) return null
  if (parent !== undefined) {
    return (
      <div class="who">
        {t.replying_to} <strong>{mention ?? parent.author?.name}</strong>
      </div>
    )
  }

  return thread.me === null ? null : <Who me={thread.me} />
}

interface FootProps {
  status: string
  label: string
  ready: boolean
  onSubmit: () => void
  onCancel: (() => void) | undefined
}

const Foot = ({ status, label, ready, onSubmit, onCancel }: FootProps) => {
  const { t } = useShared()

  return (
    <div class="foot">
      <span class="quiet" role="status">
        {status}
      </span>
      <span class="buttons">
        {onCancel !== undefined && (
          <button class="lk" type="button" onClick={onCancel}>
            {t.cancel}
          </button>
        )}
        <button class="go" type="button" disabled={!ready} onClick={onSubmit}>
          {label}
        </button>
      </span>
    </div>
  )
}

const statusLine = (t: Strings, sending: number, editing: boolean): string => {
  if (sending > 0) return t.sending(sending)

  return editing ? t.edit_note : t.hint
}

export const Composer = (props: Props) => {
  const { parent, editing, onDone, onCancel, focus } = props
  const { api, t, page, thread, reload } = useShared()
  const { text, latest, change } = useDraft(draftKey(page, props), startOf(props))
  const [tab, setTab] = useState<Tab>('write')
  const [preview, setPreview] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [dropping, setDropping] = useState(false)
  const { rating, rate } = useStars(draftKey(page, props), editing)
  const rates = ratesStars(thread, props)
  const shared = useShare()
  const handle = sharesAs(thread, props)
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const me = thread.me
  const { sending, add } = useUploads({
    latest,
    change,
    cursor: () => field.current?.selectionStart ?? latest.current.length,
    onProblem: setProblem,
  })

  useEffect(() => {
    if (focus === true) field.current?.focus()
  }, [focus])

  const apply: Apply = (edit) => {
    const area = field.current
    if (area === null) return

    const made = edit(area.value, area.selectionStart, area.selectionEnd)
    change(made.text)
    requestAnimationFrame(() => {
      area.focus()
      area.setSelectionRange(made.start, made.end)
    })
  }

  const show = async (wanted: Tab): Promise<void> => {
    setTab(wanted)
    if (wanted === 'write') return

    setPreview(undefined)
    const answered = await api.call<{ html: string }>('/api/render', {
      method: 'POST',
      json: { markdown: text },
    })
    if ('error' in answered) {
      setTab('write')
      setProblem(messageFor(t, answered.error, answered.status))
    } else {
      setPreview(answered.data.html)
    }
  }

  const send = (): Promise<Result<Comment>> =>
    editing === undefined
      ? api.call<Comment>(`/api/sites/${page.site}/comments`, {
          method: 'POST',
          json: {
            page_key: page.key,
            page_url: page.url,
            page_title: page.title,
            parent_id: parent?.id ?? null,
            markdown: text,
            rating: rates ? rating : null,
            share: handle !== undefined && shared.on,
          },
        })
      : api.call<Comment>(`/api/comments/${editing.id}`, {
          method: 'PUT',
          json: rates ? { markdown: text, rating } : { markdown: text },
        })

  const idle = !busy && sending === 0 && text.trim() !== ''

  const submit = async (): Promise<void> => {
    if (!idle) return

    setBusy(true)
    setProblem(undefined)
    const answered = await send()
    setBusy(false)

    if ('error' in answered) {
      setProblem(messageFor(t, answered.error, answered.status))
      if (answered.status === 401) await reload()

      return
    }

    change('')
    setTab('write')
    if (editing === undefined) rate(null)
    await reload()
    onDone()
  }

  const keys = (event: JSX.TargetedKeyboardEvent<HTMLTextAreaElement>): void => {
    if (!(event.ctrlKey || event.metaKey)) return

    const key = event.key.toLowerCase()
    if (key === 'enter') void submit()
    else if (key === 'b') apply((value, start, end) => wrap(value, start, end, '**', 'bold'))
    else if (key === 'i') apply((value, start, end) => wrap(value, start, end, '*', 'italic'))
    else return

    event.preventDefault()
  }

  const take = (event: Event, files: File[]): void => {
    if (me === null || files.length === 0) return

    event.preventDefault()
    add(files)
  }

  if (me?.blocked === true) return <p class="note">{t.blocked}</p>

  return (
    <div class="composer" id={editing === undefined && parent === undefined ? 'write' : undefined}>
      <Heading {...props} />

      <div
        class={dropping ? 'box dropping' : 'box'}
        onDragOver={(event) => {
          if (me === null || event.dataTransfer?.types.includes('Files') !== true) return

          event.preventDefault()
          setDropping(true)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event) => {
          setDropping(false)
          take(event, picturesIn(event.dataTransfer))
        }}
      >
        {me !== null && (
          <Bar
            tab={tab}
            onTab={(wanted) => void show(wanted)}
            tools={toolsFor(t, apply, () => picker.current?.click())}
          />
        )}
        {tab === 'write' ? (
          <textarea
            ref={field}
            aria-label={t.field}
            placeholder={t.placeholder}
            rows={me === null ? 3 : 6}
            maxLength={MARKDOWN_MAX}
            value={text}
            onInput={(event) => change(event.currentTarget.value)}
            onKeyDown={keys}
            onPaste={(event) => take(event, picturesIn(event.clipboardData))}
          />
        ) : (
          <Preview html={preview} />
        )}
        {dropping && <div class="drop">{t.drop}</div>}
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            add([...(event.currentTarget.files ?? [])])
            event.currentTarget.value = ''
          }}
        />
      </div>

      <Rate offered={rates} rating={rating} onRate={rate} />
      <Share handle={handle} on={shared.on} onChoose={shared.choose} />

      {problem !== undefined && (
        <p class="problem" role="alert">
          {problem}
        </p>
      )}

      {me === null ? (
        <SignIn onCancel={onCancel} />
      ) : (
        <Foot
          status={statusLine(t, sending, editing !== undefined)}
          label={submitLabel(t, props)}
          ready={idle}
          onSubmit={() => void submit()}
          onCancel={onCancel}
        />
      )}
    </div>
  )
}
