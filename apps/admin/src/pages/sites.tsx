import type { ModerationMode, NotifyMode, Owner, Person, ServerInfo, Site } from '@oratorium/shared'

import { moderationModes, MOST_TAGS, notifyModes, TAG_RE } from '@oratorium/shared'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import type { Api } from '../api.ts'
import type { Page } from '../shared.ts'

import { useLater, useLoad, useTitle } from '../hooks.ts'
import { CopyButton, CrossIcon, Problem, Said, Segments } from '../parts.tsx'
import { countOf, hostOf, pick, slugOf, slugProblem } from '../text.ts'

const MODERATION: Record<ModerationMode, string> = {
  open: 'Publish right away',
  first: 'Hold the first comment from each new person',
  all: 'Hold every comment',
}

const NOTIFY: Record<NotifyMode, string> = {
  none: 'Nothing',
  held: 'Comments waiting for approval',
  all: 'Every new comment',
}

const originsOf = (text: string): string[] | undefined => {
  const lines = text
    .split(/\s+/)
    .filter((line) => line !== '')
    .map((line) => (/^https?:\/\//i.test(line) ? line : `https://${line}`))

  return lines.length > 0 && lines.every((line) => URL.canParse(line)) ? lines : undefined
}

const KINDS = [
  { value: 'any', label: 'Any page' },
  { value: 'ghost', label: 'Ghost' },
  { value: 'byggvir', label: 'Byggvir' },
] as const

type Kind = (typeof KINDS)[number]['value']

const scriptOf = (public_url: string, site_id: string, page: string): string =>
  [
    '<div id="oratorium"></div>',
    `<script async src="${public_url}/embed.js"`,
    `        data-site="${site_id}"`,
    `        data-page="${page}"></script>`,
  ].join('\n')

const codeOf = (kind: Kind, public_url: string, site_id: string): string =>
  kind === 'any'
    ? scriptOf(public_url, site_id, 'YOUR-PAGE-ID')
    : kind === 'ghost'
      ? `{{#post}}\n${scriptOf(public_url, site_id, 'ghost-{{comment_id}}')}\n{{/post}}`
      : `Server address  ${public_url}\nSite ID         ${site_id}`

const EmbedHelp = ({ kind }: { kind: Kind }) =>
  kind === 'any' ? (
    <small>
      <code>data-page</code> is your own lasting ID for the page. Leave it out to use the page's canonical
      address.
    </small>
  ) : kind === 'ghost' ? (
    <small>
      Paste this into your theme's <code>post.hbs</code> where the comments should show. Ghost fills in a
      lasting ID for each post, so comments stay with a post when its address changes.
    </small>
  ) : (
    <small>Nothing to paste: enter these two in Byggvir's settings.</small>
  )

const Embed = ({ public_url, site_id }: { public_url: string; site_id: string }) => {
  const [kind, setKind] = useState<Kind>('any')
  const code = codeOf(kind, public_url, site_id === '' ? 'YOUR-SITE-ID' : site_id)

  return (
    <div class="f split">
      <div class="cardhead">
        <span class="label">Embed code</span>
        <Segments label="Kind of page" options={KINDS} value={kind} pick={setKind} tight />
      </div>
      <pre class="code" tabIndex={0} aria-label="Embed code">
        {code}
      </pre>
      <div class="under">
        <EmbedHelp kind={kind} />
        <CopyButton text={code} />
      </div>
    </div>
  )
}

interface OwnersProps {
  api: Api
  owners: Owner[]
  change: (owners: Owner[]) => void
}

const Owners = ({ api, owners, change }: OwnersProps) => {
  const [typed, setTyped] = useState('')
  const settled = useLater(typed.trim(), 250)
  const found = useLoad(
    async () =>
      settled === '' ? [] : api.get<Person[]>(`/api/admin/people?q=${encodeURIComponent(settled)}`),
    [settled],
  )
  const offered = (found.data ?? [])
    .filter((person) => owners.every((owner) => owner.id !== person.id))
    .slice(0, 6)

  return (
    <div class="f">
      <label for="s-owner">Owners</label>
      <div class="chips">
        {owners.map((owner) => (
          <span key={owner.id} class="chip line person">
            {owner.name}
            <button
              type="button"
              aria-label={`Remove ${owner.name}`}
              onClick={() => change(owners.filter((kept) => kept.id !== owner.id))}
            >
              <CrossIcon />
            </button>
          </span>
        ))}
        <input
          id="s-owner"
          class="field slim owner"
          type="search"
          autocomplete="off"
          placeholder="Add a person who has signed in"
          value={typed}
          onInput={(event) => setTyped(event.currentTarget.value)}
        />
      </div>
      {typed.trim() === '' || found.data === undefined ? null : offered.length === 0 ? (
        <p class="hint" role="status">
          No one else who has signed in matches that.
        </p>
      ) : (
        <ul class="offers" aria-label="People who match">
          {offered.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                class="offer"
                onClick={() => {
                  change([...owners, { id: person.id, name: person.name, email: person.email }])
                  setTyped('')
                }}
              >
                <strong>{person.name}</strong>
                {person.email === null ? null : <span class="meta"> {person.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Problem failure={found.failure} />
      <small>
        Owners approve and hide comments on this site, on the page itself or in their queue, and get an Author
        badge. They cannot block people or change settings.
      </small>
    </div>
  )
}

interface RemoveProps {
  what: string
  warning: string
  remove: () => Promise<unknown>
}

export const Remove = ({ what, warning, remove }: RemoveProps) => {
  const [open, setOpen] = useState(false)
  const [failure, setFailure] = useState<unknown>()

  return open ? (
    <div class="confirm" role="group" aria-label={`Remove this ${what}`}>
      <p>{warning}</p>
      <div class="row">
        <button
          type="button"
          class="button danger"
          onClick={() => {
            setFailure(undefined)
            void remove().catch(setFailure)
          }}
        >
          Remove the {what}
        </button>
        <button type="button" class="button" onClick={() => setOpen(false)}>
          Keep it
        </button>
      </div>
      <Problem failure={failure} />
    </div>
  ) : (
    <button type="button" class="link danger" onClick={() => setOpen(true)}>
      Remove this {what}…
    </button>
  )
}

interface FormProps {
  api: Api
  site: Site | undefined
  public_url: string
  saved: (site: Site, said: string) => void
  removed: (said: string) => void
}

const problemIn = (id: string, origins: string[] | undefined): string | undefined =>
  slugProblem(id, 'site ID') ??
  (origins === undefined
    ? 'Give at least one address, one per line, such as https://blog.example.org.'
    : undefined)

const tagsOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((tag) => tag.replace(/^#+/, ''))
      .filter((tag) => tag !== ''),
  ),
]

const tagProblem = (tags: string[]): string | undefined => {
  const wrong = tags.find((tag) => !TAG_RE.test(tag))
  if (wrong !== undefined) {
    return `“#${wrong}” does not work as a hashtag. Use letters, digits and _, with at least one letter.`
  }

  return tags.length > MOST_TAGS ? `A site can add at most ${MOST_TAGS} hashtags.` : undefined
}

const shownTags = (tags: string[]): string => tags.map((tag) => `#${tag}`).join(' ')

const LANGUAGES =
  'ar bg ca cs cy da de el en eo es et eu fa fi fr ga gl he hi hr hu id is it ja ko lt lv nb nl nn pl pt ro ru sk sl sr sv th tr uk vi zh'.split(
    ' ',
  )

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

const languagesWith = (chosen: string): { code: string; name: string }[] =>
  [...new Set([...LANGUAGES, ...(chosen === '' ? [] : [chosen])])]
    .map((code) => ({ code, name: languageNames.of(code) ?? code }))
    .sort((one, other) => one.name.localeCompare(other.name))

interface PostsProps {
  tags: string
  language: string
  setTags: (tags: string) => void
  setLanguage: (language: string) => void
}

const Posts = ({ tags, language, setTags, setLanguage }: PostsProps) => (
  <div class="pair">
    <div class="f">
      <label for="s-tags">Hashtags on fediverse posts</label>
      <input
        id="s-tags"
        class="field"
        type="text"
        autocomplete="off"
        spellcheck={false}
        placeholder="#recipe #baking"
        aria-describedby="s-tags-help"
        value={tags}
        onInput={(event) => setTags(event.currentTarget.value)}
      />
      <small id="s-tags-help">Added when a new comment is also posted from the writer's own account.</small>
    </div>
    <div class="f">
      <label for="s-language">Language of those posts</label>
      <select
        id="s-language"
        class="field"
        aria-describedby="s-language-help"
        value={language}
        onChange={(event) => setLanguage(event.currentTarget.value)}
      >
        <option value="">Each writer's own default</option>
        {languagesWith(language).map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
      <small id="s-language-help">Lets readers filter and translate them. Used for replies too.</small>
    </div>
  </div>
)

const postSettings = (site: Site | undefined): { tags: string; language: string } => ({
  tags: shownTags(site?.post_tags ?? []),
  language: site?.post_language ?? '',
})

const asksStars = (site: Site | undefined): boolean => site?.ratings ?? false

const Form = ({ api, site, public_url, saved, removed }: FormProps) => {
  const [name, setName] = useState(site?.name ?? '')
  const [id, setId] = useState(site?.id ?? '')
  const [touched, setTouched] = useState(false)
  const [origins, setOrigins] = useState(site?.origins.join('\n') ?? '')
  const [moderation, setModeration] = useState<ModerationMode>(site?.moderation ?? 'first')
  const [notify, setNotify] = useState<NotifyMode>(site?.notify ?? 'held')
  const [ratings, setRatings] = useState(asksStars(site))
  const [posts, setPosts] = useState(postSettings(site))
  const [owners, setOwners] = useState<Owner[]>(site?.owners ?? [])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()

  const save = () => {
    const parsed = originsOf(origins)
    const post_tags = tagsOf(posts.tags)
    const problem = problemIn(id, parsed) ?? tagProblem(post_tags)
    if (problem !== undefined) return setFailure(problem)

    const body = {
      id,
      name,
      origins: parsed,
      moderation,
      notify,
      ratings,
      post_tags,
      post_language: posts.language === '' ? null : posts.language,
      owner_ids: owners.map((owner) => owner.id),
    }
    setBusy(true)
    setFailure(undefined)
    void (
      site === undefined
        ? api.post<Site>('/api/admin/sites', body)
        : api.put<Site>(`/api/admin/sites/${encodeURIComponent(site.id)}`, body)
    )
      .then((answer) => {
        setOrigins(answer.origins.join('\n'))
        setPosts(postSettings(answer))
        saved(answer, site === undefined ? `${answer.name} is added. Its embed code is below.` : 'Saved.')
      })
      .catch(setFailure)
      .then(() => setBusy(false))
  }

  return (
    <form
      class="card form"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <div class="pair">
        <div class="f">
          <label for="s-name">Name</label>
          <input
            id="s-name"
            class="field"
            type="text"
            required
            maxLength={80}
            value={name}
            onInput={(event) => {
              setName(event.currentTarget.value)
              if (site === undefined && !touched) setId(slugOf(event.currentTarget.value))
            }}
          />
          <small>Shown in the sign-in window.</small>
        </div>
        <div class="f">
          <label for="s-id">Site ID</label>
          <input
            id="s-id"
            class="field mono"
            type="text"
            required
            maxLength={40}
            readOnly={site !== undefined}
            aria-describedby="s-id-help"
            value={id}
            onInput={(event) => {
              setId(event.currentTarget.value)
              setTouched(true)
            }}
          />
          <small id="s-id-help">
            {site === undefined
              ? 'Used in the embed code. Lowercase letters, digits and hyphens. Fixed once created.'
              : 'Used in the embed code. Fixed once created.'}
          </small>
        </div>
      </div>

      <div class="f">
        <label for="s-origins">Addresses that may show these comments</label>
        <textarea
          id="s-origins"
          class="field mono"
          rows={Math.max(2, origins.split('\n').length)}
          required
          spellcheck={false}
          aria-describedby="s-origins-help"
          value={origins}
          onInput={(event) => setOrigins(event.currentTarget.value)}
        />
        <small id="s-origins-help">One per line. Pages anywhere else are refused.</small>
      </div>

      <fieldset class="f">
        <legend>New comments</legend>
        {moderationModes.map((mode) => (
          <label key={mode} class="option">
            <input
              type="radio"
              name="moderation"
              checked={moderation === mode}
              onChange={() => setModeration(mode)}
            />
            {MODERATION[mode]}
          </label>
        ))}
      </fieldset>

      <fieldset class="f">
        <legend>Email the owners about</legend>
        {notifyModes.map((mode) => (
          <label key={mode} class="option">
            <input type="radio" name="notify" checked={notify === mode} onChange={() => setNotify(mode)} />
            {NOTIFY[mode]}
          </label>
        ))}
      </fieldset>

      <fieldset class="f">
        <legend>Reviews</legend>
        <label class="option">
          <input
            type="checkbox"
            checked={ratings}
            onChange={(event) => setRatings(event.currentTarget.checked)}
          />
          Ask for one to five stars with each new comment
        </label>
        <small>Replies carry no stars. The page shows the average, counting each person once.</small>
      </fieldset>

      <Posts
        {...posts}
        setTags={(tags) => setPosts({ ...posts, tags })}
        setLanguage={(language) => setPosts({ ...posts, language })}
      />

      <Owners api={api} owners={owners} change={setOwners} />

      <Embed public_url={public_url} site_id={id} />

      <Problem failure={failure} special={{ taken: 'That site ID is already in use. Pick another one.' }} />

      <div class="ends">
        <button type="submit" class="button primary large" disabled={busy}>
          Save
        </button>
        {site === undefined ? null : (
          <Remove
            what="site"
            warning={`Remove ${site.name}? Its ${countOf(site.comment_count, 'comment is', 'comments are')} deleted with it, and this cannot be undone.`}
            remove={() =>
              api
                .remove(`/api/admin/sites/${encodeURIComponent(site.id)}`)
                .then(() => removed(`${site.name} and its comments are removed.`))
            }
          />
        )}
      </div>
    </form>
  )
}

export const Sites = ({ api, id }: Page & { id?: string }) => {
  const { route } = useLocation()
  const [said, setSaid] = useState({ text: '', at: '' })
  const sites = useLoad(() => api.get<Site[]>('/api/admin/sites'), [])
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [])
  const { adding, chosen } = pick(sites.data, id)

  useTitle(adding ? 'Add a site' : (chosen?.name ?? 'Sites'))

  return (
    <>
      <h1>Sites</h1>
      <Said>{said.at === (id ?? '') ? said.text : ''}</Said>
      <Problem failure={sites.failure ?? info.failure} />
      {sites.data === undefined || info.data === undefined ? null : (
        <div class="columns">
          <nav class="list" aria-label="Sites">
            {sites.data.map((site) => (
              <a
                key={site.id}
                class="item tall"
                href={`/admin/sites/${site.id}`}
                aria-current={site.id === chosen?.id ? 'true' : undefined}
              >
                <strong>{site.name}</strong>
                <span>{site.origins.map(hostOf).join(', ')}</span>
              </a>
            ))}
            <a class="item add" href="/admin/sites/new" aria-current={adding ? 'true' : undefined}>
              Add a site
            </a>
          </nav>
          {adding || chosen !== undefined ? (
            <Form
              key={chosen?.id ?? 'new'}
              api={api}
              site={chosen}
              public_url={info.data.public_url}
              saved={(site, text) => {
                setSaid({ text, at: site.id })
                void sites.reload().then(() => route(`/admin/sites/${site.id}`, true))
              }}
              removed={(text) => {
                setSaid({ text, at: '' })
                void sites.reload().then(() => route('/admin/sites', true))
              }}
            />
          ) : (
            <p class="empty">There is no site with the ID “{id}”. Pick one from the list, or add it.</p>
          )}
        </div>
      )}
    </>
  )
}
