import type { AdminMe, ModerationList } from '@oratorium/shared'

import { render } from 'preact'
import { LocationProvider, Router, useLocation } from 'preact-iso'
import { useEffect, useMemo, useState } from 'preact/hooks'

import type { Api } from './api.ts'
import type { SignInFailure } from './auth.ts'
import type { Routed, Shared } from './shared.ts'

import { dropToken, keepToken, makeApi, tokenOf } from './api.ts'
import { takePass } from './auth.ts'
import './app.css'
import { Comment } from './pages/comment.tsx'
import { Comments } from './pages/comments.tsx'
import { Notifications } from './pages/notifications.tsx'
import { People } from './pages/people.tsx'
import { Providers } from './pages/providers.tsx'
import { Settings } from './pages/settings.tsx'
import { Setup } from './pages/setup.tsx'
import { SignIn } from './pages/signin.tsx'
import { Sites } from './pages/sites.tsx'
import { Lone, Problem } from './parts.tsx'

const plain = makeApi()

const signedOut = (answer: AdminMe): AdminMe => ({ ...answer, me: null, owner_of: [] })

const whoAmI = async (): Promise<AdminMe> => {
  const used = tokenOf()
  const answer = await plain.get<AdminMe>('/api/admin/me')
  if (answer.me === null && used !== undefined && tokenOf() === used) dropToken()

  return answer
}

const Lost = (_route: Routed) => (
  <>
    <h1>Nothing here</h1>
    <p>
      This address does not lead anywhere. <a href="/admin/">Go to the comments.</a>
    </p>
  </>
)

const isOn = (path: string, href: string): boolean =>
  href === '/admin/' ? path === '/admin' || path.startsWith('/admin/comments') : path.startsWith(href)

const Side = ({ me, admin, owned, waiting, out }: Shared & { out: () => void }) => {
  const { path } = useLocation()
  const link = (href: string, label: string, badge = 0) => (
    <a class="nav" href={href} aria-current={isOn(path, href) ? 'page' : undefined}>
      {label}
      {badge === 0 ? null : (
        <span class="chip wait">
          {badge}
          <span class="unseen"> waiting for approval</span>
        </span>
      )}
    </a>
  )

  return (
    <aside class="side">
      <div class="brand">Oratorium</div>
      <nav aria-label={admin ? 'Admin' : 'Site owner'}>
        {link('/admin/', 'Comments', waiting)}
        {link('/admin/notifications', 'Notifications')}
        {admin ? link('/admin/sites', 'Sites') : null}
        {admin ? link('/admin/providers', 'Sign-in providers') : null}
        {admin ? link('/admin/people', 'People') : null}
        {admin ? link('/admin/settings', 'Settings') : null}
      </nav>
      <div class="who">
        <span>Signed in as {me.name}</span>
        {admin || owned.length === 0 ? null : (
          <span>Owner of {owned.map((site) => site.name).join(', ')}</span>
        )}
        <button type="button" class="link" onClick={out}>
          Sign out
        </button>
      </div>
    </aside>
  )
}

const Pages = (shared: Shared) =>
  shared.admin ? (
    <Router>
      <Comments path="/admin/" {...shared} />
      <Comment path="/admin/comments/:id" {...shared} />
      <Sites path="/admin/sites" {...shared} />
      <Sites path="/admin/sites/:id" {...shared} />
      <Providers path="/admin/providers" {...shared} />
      <Providers path="/admin/providers/:id" {...shared} />
      <People path="/admin/people" {...shared} />
      <Settings path="/admin/settings" {...shared} />
      <Notifications path="/admin/notifications" {...shared} />
      <Lost default />
    </Router>
  ) : (
    <Router>
      <Comment path="/admin/comments/:id" {...shared} />
      <Notifications path="/admin/notifications" {...shared} />
      <Comments default {...shared} />
    </Router>
  )

const Reader = ({ api, name, out }: { api: Api; name: string; out: () => void }) => (
  <Lone wide>
    <Notifications api={api} />
    <p class="foot bottom">
      Signed in as {name}.{' '}
      <button type="button" class="link" onClick={out}>
        Sign out
      </button>
    </p>
  </Lone>
)

const Nothing = ({ name, out }: { name: string; out: () => void }) => (
  <Lone>
    <h1>Nothing for you here</h1>
    <p>
      You are signed in as {name}. This account can comment, but it does not look after any site on this
      server. You can still <a href="/admin/notifications">choose your notifications</a>.
    </p>
    <p>
      <button type="button" class="button" onClick={out}>
        Sign out
      </button>
    </p>
  </Lone>
)

const App = ({ failed }: { failed: SignInFailure | undefined }) => {
  const { path } = useLocation()
  const [seen, setSeen] = useState<AdminMe>()
  const [failure, setFailure] = useState<unknown>()
  const [waiting, setWaiting] = useState(0)

  const reload = () => whoAmI().then(setSeen).catch(setFailure)

  const api = useMemo(() => {
    const recheck = async () => {
      const answer = await whoAmI()
      if (answer.me?.role === 'admin') dropToken()
      setSeen(answer.me?.role === 'admin' ? signedOut(answer) : answer)
    }

    return makeApi({
      refused: (status, asked) => {
        if (status === 401 || (status === 403 && asked.startsWith('/api/admin/'))) {
          void recheck().catch(setFailure)
        }
      },
    })
  }, [])

  useEffect(() => {
    void reload()
  }, [])

  const me = seen?.me ?? null
  const admin = me?.role === 'admin'
  const moderates = admin || (seen?.owner_of.length ?? 0) > 0

  useEffect(() => {
    if (!moderates) return

    void api
      .get<ModerationList>('/api/moderation/comments?status=pending')
      .then((list) => setWaiting(list.pending_count))
      .catch(() => undefined)
  }, [me?.id, moderates])

  if (seen === undefined) {
    return failure === undefined ? null : (
      <Lone>
        <h1>Oratorium is not answering</h1>
        <Problem failure={failure} />
      </Lone>
    )
  }

  if (path === '/admin/setup') return <Setup seen={seen} />

  if (me === null) return <SignIn seen={seen} failed={failed} done={() => void reload()} />

  const out = () => {
    void plain
      .post('/api/logout')
      .catch(() => undefined)
      .then(() => {
        dropToken()
        setSeen(signedOut(seen))
      })
  }

  if (!moderates && path === '/admin/notifications') return <Reader api={api} name={me.name} out={out} />
  if (!moderates) return <Nothing name={me.name} out={out} />

  const shared: Shared = {
    api,
    me,
    admin,
    owned: seen.owner_of,
    dev_login: seen.dev_login,
    waiting,
    counted: setWaiting,
  }

  return (
    <div class="shell">
      <Side {...shared} out={out} />
      <main class="main">
        <Pages {...shared} />
      </main>
    </div>
  )
}

const root = document.querySelector('#app')

const start = async (): Promise<void> => {
  const back = await takePass()
  if (back !== undefined && 'session' in back) keepToken(back.session.token)
  const failed = back !== undefined && 'failed' in back ? back.failed : undefined
  if (root === null) return

  render(
    <LocationProvider scope="/admin">
      <App failed={failed} />
    </LocationProvider>,
    root,
  )
}

void start()
