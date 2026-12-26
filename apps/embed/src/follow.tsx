import { useState } from 'preact/hooks'

import { useShared } from './context.ts'

const WATCH_MS = 800

type State = 'idle' | 'waiting' | 'blocked' | 'failed'

export const Following = () => {
  const { api, t, lang, page, thread, reload } = useShared()
  const [state, setState] = useState<State>('idle')
  const { follow, me } = thread
  if (follow === null || me === null || me.blocked) return null

  const settle = async (failed: boolean): Promise<void> => {
    setState(failed ? 'failed' : 'idle')
    await reload()
  }

  const set = async (following: boolean): Promise<boolean> => {
    const answered = await api.call(`/api/sites/${page.site}/follow`, {
      method: 'PUT',
      json: { page_key: page.key, page_url: page.url, page_title: page.title, following },
    })

    return 'error' in answered
  }

  const allow = async (popup: Window): Promise<boolean> => {
    const answered = await api.call<{ ticket: string }>('/api/push/tickets', {
      method: 'POST',
      json: { site_id: page.site, language: lang.toLowerCase().startsWith('sv') ? 'sv' : 'en' },
    })
    if ('error' in answered) return true

    popup.location.href = `${api.server}/push?ticket=${encodeURIComponent(answered.data.ticket)}`
    const watch = setInterval(() => {
      if (!popup.closed) return

      clearInterval(watch)
      void settle(false)
    }, WATCH_MS)

    return false
  }

  const start = async (): Promise<void> => {
    const popup = window.open('', 'oratorium-push', 'popup,width=460,height=640')
    if (popup === null) return setState('blocked')

    setState('waiting')
    addEventListener('focus', () => void reload(), { once: true })
    if (await allow(popup)) {
      popup.close()
      await settle(true)
    }
  }

  const choose = (following: boolean): void => void set(following).then(settle)

  const silence = (): void =>
    void api
      .call(`/api/sites/${page.site}/push`, { method: 'DELETE' })
      .then((answered) => settle('error' in answered))

  const said = {
    idle: follow.following ? t.following : '',
    waiting: t.push_waiting,
    blocked: t.push_blocked,
    failed: t.push_failed,
  }[state]

  return (
    <div class="acts follow">
      <span class="quiet" role="status">
        {said}
      </span>
      <button class="lk" type="button" onClick={() => choose(!follow.following)}>
        {follow.following ? t.unfollow : t.follow}
      </button>
      {follow.following && !follow.push_here && (
        <button class="lk" type="button" onClick={() => void start()}>
          {t.push_on}
        </button>
      )}
      {follow.push_here && (
        <button class="lk" type="button" onClick={silence}>
          {t.push_off}
        </button>
      )}
    </div>
  )
}
