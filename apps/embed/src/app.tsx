import type { Author, Comment, CommentStatus, Session, Thread } from '@oratorium/shared'

import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

import type { Api } from './api.ts'
import type { PageInfo, Shared } from './context.ts'
import type { Strings } from './strings.ts'

import { Composer } from './composer.tsx'
import { Ctx, useShared } from './context.ts'
import { Following } from './follow.tsx'
import { History } from './history.tsx'
import { Avatar, Stars } from './parts.tsx'
import { fullTime, relativeTime } from './time.ts'

const WATCH_MS = 800

const SETTLE_MS = 2500

interface Ticket {
  ticket: string
  state: string
}

const stoneText = (t: Strings, stone: Comment['tombstone']): string => {
  if (stone === 'removed') return t.removed_stone

  return stone === 'held' ? t.held_stone : t.hidden_stone
}

const passOf = (data: unknown): string | undefined =>
  typeof data === 'object' && data !== null && 'oratorium' in data && typeof data.oratorium === 'string'
    ? data.oratorium
    : undefined

const Stamp = ({ comment }: { comment: Comment }) => {
  const { lang } = useShared()

  return (
    <a class="quiet" href={`#oratorium-${comment.id}`} title={fullTime(comment.created_at, lang)}>
      <time dateTime={comment.created_at}>{relativeTime(comment.created_at, lang)}</time>
    </a>
  )
}

const Notes = ({ comment }: { comment: Comment }) => {
  const { t, thread } = useShared()
  if (comment.status === 'visible') return null

  const pending = comment.status === 'pending'
  if (comment.mine && !thread.can_moderate) {
    return <p class="flag">{pending ? t.waiting_mine : t.hidden_mine}</p>
  }

  return (
    <p class="flag">
      <strong>{pending ? t.waiting : t.hidden}</strong>
      {!pending && ` · ${t.hidden_note(comment.author?.name ?? '')}`}
    </p>
  )
}

interface Act {
  label: string
  run: () => void
}

const ownActs = (t: Strings, comment: Comment, writable: boolean, onMode: (mode: Mode) => void): Act[] => [
  ...(comment.status === 'visible' ? [{ label: t.reply, run: () => onMode('reply') }] : []),
  ...(comment.mine && writable ? [{ label: t.edit, run: () => onMode('edit') }] : []),
  ...(comment.mine ? [{ label: t.remove, run: () => onMode('confirm') }] : []),
]

const moderatorActs = (t: Strings, comment: Comment, set: (status: CommentStatus) => void): Act[] => [
  ...(comment.status === 'pending' ? [{ label: t.approve, run: () => set('visible') }] : []),
  ...(comment.status === 'hidden' ? [{ label: t.show_again, run: () => set('visible') }] : []),
  ...(comment.status !== 'hidden' && !comment.mine ? [{ label: t.hide, run: () => set('hidden') }] : []),
]

const Actions = ({ comment, onMode }: { comment: Comment; onMode: (mode: Mode) => void }) => {
  const { api, t, thread, reload } = useShared()
  const set = (status: CommentStatus): void => {
    void api.call(`/api/comments/${comment.id}/status`, { method: 'POST', json: { status } }).then(reload)
  }
  const acts = [
    ...ownActs(t, comment, thread.me?.blocked === false, onMode),
    ...(thread.can_moderate ? moderatorActs(t, comment, set) : []),
  ]
  const blockable = thread.me?.role === 'admin' && !comment.mine && comment.status !== 'visible'

  return (
    <div class="acts">
      {acts.map((act) => (
        <button key={act.label} class="lk" type="button" onClick={act.run}>
          {act.label}
        </button>
      ))}
      {blockable && (
        <a class="lk" href={`${api.server}/admin/comments/${comment.id}`} target="_blank" rel="noopener">
          {t.block(comment.author?.name ?? '')}
        </a>
      )}
    </div>
  )
}

const OUT = { target: '_blank', rel: 'nofollow noopener ugc' }

const Name = ({ author }: { author: Author }) =>
  author.url === null ? (
    <strong>{author.name}</strong>
  ) : (
    <a href={author.url} {...OUT}>
      <strong>{author.name}</strong>
    </a>
  )

const Elsewhere = ({ url }: { url: string | null }) => {
  const { t } = useShared()
  const host = /^https?:\/\/([^/]+)/.exec(url ?? '')?.[1]

  return url === null || host === undefined ? null : (
    <a class="quiet" href={url} {...OUT}>
      {t.on_host(host)}
    </a>
  )
}

type Mode = 'view' | 'reply' | 'edit' | 'confirm'

const Item = ({ comment, replies, root }: { comment: Comment; replies: Comment[]; root: Comment }) => {
  const { api, t, lang, reload, openHistory } = useShared()
  const [mode, setMode] = useState<Mode>('view')
  const small = comment.parent_id !== null
  const author = comment.author

  const remove = async (): Promise<void> => {
    await api.call(`/api/comments/${comment.id}`, { method: 'DELETE' })
    await reload()
  }

  if (comment.tombstone !== null || author === null) {
    return (
      <article id={`oratorium-${comment.id}`} class="item">
        <span class="gap" aria-hidden="true" />
        <div class="main">
          <p class="stone">
            {stoneText(t, comment.tombstone)} · {relativeTime(comment.created_at, lang)}
          </p>
          <Replies replies={replies} root={comment} />
        </div>
      </article>
    )
  }

  return (
    <article id={`oratorium-${comment.id}`} class={comment.status === 'visible' ? 'item' : 'item held'}>
      <Avatar name={author.name} url={author.avatar_url} size={small ? 32 : 40} />
      <div class="main">
        <div class="meta">
          <Name author={author} />
          {author.owner && <span class="badge">{t.author}</span>}
          {comment.rating !== null && <Stars rating={comment.rating} label={t.rated(comment.rating)} />}
          <Stamp comment={comment} />
          {comment.version_count > 1 && (
            <button class="lk quiet" type="button" onClick={() => openHistory(comment)}>
              {t.edited}
            </button>
          )}
          <Elsewhere url={comment.fediverse_url} />
        </div>
        <Notes comment={comment} />
        {mode === 'edit' ? (
          <Composer editing={comment} onDone={() => setMode('view')} onCancel={() => setMode('view')} focus />
        ) : (
          <div class="body" dangerouslySetInnerHTML={{ __html: comment.html }} />
        )}
        {mode === 'view' && <Actions comment={comment} onMode={setMode} />}
        {mode === 'confirm' && (
          <div class="acts" role="group" aria-label={t.remove_ask}>
            <span>{t.remove_ask}</span>
            <button class="lk danger" type="button" onClick={() => void remove()}>
              {t.remove}
            </button>
            <button class="lk" type="button" onClick={() => setMode('view')}>
              {t.cancel}
            </button>
          </div>
        )}
        {mode === 'reply' && (
          <Composer
            parent={root}
            mention={small ? author.name : undefined}
            onDone={() => setMode('view')}
            onCancel={() => setMode('view')}
            focus
          />
        )}
        <Replies replies={replies} root={comment} />
      </div>
    </article>
  )
}

const Replies = ({ replies, root }: { replies: Comment[]; root: Comment }) =>
  replies.length === 0 ? null : (
    <div class="replies">
      {replies.map((reply) => (
        <Item key={reply.id} comment={reply} replies={[]} root={root} />
      ))}
    </div>
  )

const OwnerNote = () => {
  const { api, t, thread } = useShared()
  if (!thread.can_moderate) return null

  const waiting = thread.comments.filter((comment) => comment.status === 'pending').length
  const hidden = thread.comments.filter((comment) => comment.status === 'hidden').length
  const parts = [
    waiting > 0 ? t.owner_waiting(waiting) : '',
    hidden > 0 ? t.owner_hidden(hidden) : '',
  ].filter((part) => part !== '')

  return (
    <p class="note">
      {t.owner_note} {parts.length > 0 && `${parts.join(', ')}. `}
      <a href={`${api.server}/admin/`} target="_blank" rel="noopener">
        {t.queue}
      </a>
    </p>
  )
}

interface Props {
  api: Api
  page: PageInfo
  t: Strings
  lang: string
  root: ShadowRoot
}

export const App = ({ api, page, t, lang, root }: Props) => {
  const [thread, setThread] = useState<Thread | undefined>()
  const [failure, setFailure] = useState<string | undefined>()
  const [signing, setSigning] = useState<Shared['signing']>('idle')
  const [history, setHistory] = useState<Comment | undefined>()
  const waiting = useRef<Ticket | undefined>(undefined)

  const reload = useCallback(async (): Promise<void> => {
    const used = api.token()
    const answered = await api.call<Thread>(
      `/api/sites/${encodeURIComponent(page.site)}/thread?page=${encodeURIComponent(page.key)}`,
    )
    if ('error' in answered) {
      setFailure(answered.status === 403 || answered.status === 404 ? t.not_allowed : t.load_failed)

      return
    }
    if (answered.data.me === null && used !== null && api.token() === used) api.setToken(null)

    setFailure(undefined)
    setThread(answered.data)
    root.host.dispatchEvent(
      new CustomEvent('oratorium:thread', {
        bubbles: true,
        detail: {
          count: answered.data.comments.filter(
            (comment) => comment.tombstone === null && comment.status === 'visible',
          ).length,
          rating: answered.data.rating_summary === null ? null : { ...answered.data.rating_summary },
        },
      }),
    )
  }, [api, page, t, root])

  useEffect(() => {
    void reload().then(() => {
      const wanted = location.hash.startsWith('#oratorium-')
        ? root.getElementById(location.hash.slice(1))
        : null
      wanted?.scrollIntoView()
    })
  }, [reload, root])

  const finish = useCallback(
    async (pass: string): Promise<void> => {
      const [state, code] = pass.split('.')
      const held = waiting.current
      if (held === undefined || held.state !== state) return

      waiting.current = undefined
      const claimed = await api.call<Session | { pending: true }>('/api/auth/claim', {
        method: 'POST',
        json: { ticket: held.ticket, code },
      })
      if ('data' in claimed && 'token' in claimed.data) {
        api.setToken(claimed.data.token)
        setSigning('idle')
        await reload()
      } else {
        setSigning('failed')
      }
    },
    [api, reload],
  )

  useEffect(() => {
    const home = new URL(api.server).origin
    const onMessage = (event: MessageEvent<unknown>): void => {
      const pass = event.origin === home ? passOf(event.data) : undefined
      if (pass !== undefined) void finish(pass)
    }
    const onStorage = (event: StorageEvent): void => {
      if (event.key === `${api.key}:pass` && event.newValue !== null) {
        localStorage.removeItem(event.key)
        void finish(event.newValue)
      } else if (event.key === api.key) {
        void reload()
      }
    }

    addEventListener('message', onMessage)
    addEventListener('storage', onStorage)

    return () => {
      removeEventListener('message', onMessage)
      removeEventListener('storage', onStorage)
    }
  }, [api, finish, reload])

  const signIn = (provider: string, connect = false): void => {
    const popup = window.open('', 'oratorium-login', 'popup,width=460,height=640')
    if (popup === null) {
      setSigning('blocked')

      return
    }

    setSigning('waiting')
    void api
      .call<Ticket>('/api/auth/tickets', {
        method: 'POST',
        json: { site_id: page.site, return_url: location.href.split('#')[0], connect },
      })
      .then((ticketed) => {
        if ('error' in ticketed) {
          popup.close()
          setSigning('failed')

          return
        }

        waiting.current = ticketed.data
        popup.location.href = `${api.server}/auth/start/${encodeURIComponent(provider)}?state=${encodeURIComponent(ticketed.data.state)}`

        const watch = setInterval(() => {
          if (!popup.closed) return

          clearInterval(watch)
          setTimeout(() => setSigning((now) => (now === 'waiting' ? 'idle' : now)), SETTLE_MS)
        }, WATCH_MS)
      })
  }

  const signOut = (): void => {
    void api.call('/api/logout', { method: 'POST' }).then(() => {
      api.setToken(null)

      return reload()
    })
  }

  if (thread === undefined) {
    return (
      <section class="o" aria-busy={failure === undefined}>
        <p class="quiet">{failure ?? t.loading}</p>
        {failure === t.load_failed && (
          <button class="lk" type="button" onClick={() => void reload()}>
            {t.retry}
          </button>
        )}
      </section>
    )
  }

  const shared: Shared = {
    api,
    t,
    lang,
    page,
    thread,
    reload,
    signIn,
    signOut,
    signing,
    openHistory: setHistory,
  }
  const top = thread.comments.filter((comment) => comment.parent_id === null)
  const count = thread.comments.filter((comment) => comment.tombstone === null).length
  const summary = thread.rating_summary

  return (
    <Ctx.Provider value={shared}>
      <section class="o" aria-label={t.comments(count)} lang={lang}>
        <div class="head">
          <h2>{count === 0 ? t.none : t.comments(count)}</h2>
          {summary !== null && (
            <span class="sum">
              <span class="stars" aria-hidden="true">
                ★
              </span>{' '}
              {t.average(summary.average.toLocaleString(lang, { minimumFractionDigits: 1 }), summary.count)}
            </span>
          )}
          {count > 2 && (
            <a
              href="#write"
              onClick={(event) => {
                event.preventDefault()
                root.querySelector<HTMLTextAreaElement>('#write textarea')?.focus()
              }}
            >
              {t.write_link}
            </a>
          )}
        </div>
        <Following />
        <OwnerNote />
        {top.map((comment) => (
          <Item
            key={comment.id}
            comment={comment}
            root={comment}
            replies={thread.comments.filter((reply) => reply.parent_id === comment.id)}
          />
        ))}
        <Composer onDone={() => undefined} />
        <p class="by quiet">
          {t.by}{' '}
          <a href={thread.source_url} target="_blank" rel="noopener">
            Oratorium
          </a>
        </p>
        {history !== undefined && <History comment={history} onClose={() => setHistory(undefined)} />}
      </section>
    </Ctx.Provider>
  )
}
