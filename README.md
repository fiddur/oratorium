# Oratorium

A small comment server you run yourself. One server gives any number of web pages a comment section:
a Ghost blog, a recipe site, a static page. Readers sign in with a provider you choose (Google,
Facebook, your own single sign-on) and write in markdown with a live preview and pictures.

- One container, one SQLite file, one script tag on the page.
- Sign-in through OpenID Connect or Facebook Login. One button per provider you switch on.
- Replies one level deep. Every edit is kept (up to 30 per comment), and readers can open the earlier
  versions.
- Per site: publish right away, hold a person's first comment, or hold everything. Where everything is
  held, an edit to an approved comment waits for approval again.
- Site owners approve and hide comments on the page itself. The admin can block a person.
- The script on the page is about 17 kB compressed (brotli; 19 kB with gzip) and brings no trackers and no
  cookies.

## Run it

```yaml
services:
  oratorium:
    image: ghcr.io/fiddur/oratorium:main
    restart: unless-stopped
    env_file: .env
    ports:
      - '127.0.0.1:3000:3000'
    volumes:
      - ./data:/data
```

Put the address people will use in `.env` (see `.env.example`), start it, and put it behind a proxy that
speaks HTTPS:

```bash
mkdir -p data && sudo chown 1000:1000 data
```

```bash
echo 'PUBLIC_URL=https://comments.example.org' > .env
```

```bash
docker compose up -d
```

The proxy has to do two things besides HTTPS. It must pass the visitor's address on in
`X-Forwarded-For`, replacing whatever the visitor sent: Oratorium trusts one proxy in front of it and
uses that address to limit how often one visitor can start a sign-in. And it must let through request
bodies of 12 MB, or pictures cannot be uploaded. Caddy and Traefik do both as they come. In nginx it is
two lines next to `proxy_pass`:

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
client_max_body_size 12m;
```

The image is built for amd64.

```bash
docker compose logs oratorium | grep 'No admin yet'
```

The last command prints a one-time setup link. Open it, add your first sign-in provider, and sign in
through it: that makes you the admin. Then add a site under **Sites** and copy its embed code.

## What it stores, and where

Everything lives in the one folder mounted at `/data`. The server runs as user 1000 and has to be able
to write there:

| Path                       | What it is                                                                  |
| -------------------------- | --------------------------------------------------------------------------- |
| `oratorium.sqlite`         | Sites, people, comments with all their versions, provider settings.         |
|                            | Also the access tokens of connected fediverse accounts: keep it private.    |
| `oratorium.sqlite-wal/shm` | SQLite's write-ahead files. They belong to the database; keep them with it. |
| `images/`                  | Pictures people added to comments, one file each (`.webp` or `.svg`).       |
| `avatars/`                 | A small copy of each person's profile picture.                              |
| `push-keys`                | The key pair push notifications are signed with. Keep it private.           |
| `setup-token`              | The one-time setup secret. Useless once an admin exists.                    |

Pictures are files, not rows: the database only keeps who uploaded each one, its type and its size.
That keeps the database small and quick to copy. To back up, copy the whole folder while the container
is stopped, or take the database with `sqlite3 data/oratorium.sqlite ".backup backup.sqlite"` and copy
`images/` and `avatars/` beside it.

Each person may store 100 MB of pictures (`IMAGE_QUOTA_MB`).

## Put comments on a page

```html
<div id="oratorium"></div>
<script
  async
  src="https://comments.example.org/embed.js"
  data-site="my-site"
  data-page="YOUR-PAGE-ID"
></script>
```

`data-page` is your own lasting ID for the page. Leave it out to use the page's canonical address. The
comments take the page's font, text colour and link colour; set `--oratorium-accent`,
`--oratorium-surface` or `--oratorium-radius` on `#oratorium` to change them. The wording follows the
page's `lang` (English and Swedish so far).

**Ghost:** put the snippet in the theme's `post.hbs`, inside `{{#post}}`, with
`data-page="ghost-{{comment_id}}"`, and switch Ghost's own comments off.

The site's page in the admin lists the addresses that may show its comments. Pages anywhere else are
refused, and a sign-in made on one address cannot be used from another.

### Reviews with stars

A site can ask for one to five stars with each new comment (Sites, "Reviews"). Replies carry no stars.
The widget shows the average above the comments, counting each person once, by their newest comment
with stars, and only comments readers can see. Changing the stars is an edit like any other: it shows
in the comment's history, and on a site that holds every comment it waits for approval again.

The widget also tells the page what it loaded, so the page can show the numbers somewhere else:

```js
document.addEventListener('oratorium:thread', (event) => {
  const { count, rating } = event.detail
  console.log(count, rating?.average, rating?.count)
})
```

`count` is the number of comments every reader can see. `rating` is `null` when the site does not ask
for stars or nobody has given any.

## How people sign in

Add providers under **Sign-in providers**. Google, Microsoft, GitLab, Keycloak, Authentik and anything
else that speaks OpenID Connect work from their issuer address; Facebook has its own kind. Each provider
needs the redirect address shown on its page registered on the provider's side.

Signing in opens a small window on the comment server, so nothing depends on third-party cookies. The
page that asked holds one half of a secret and the window hands the other half back to that page only,
so a sign-in link sent to someone else gives the sender nothing. A session only works for the site it
was made on, and the queue and the admin pages only accept a sign-in made on the server's own pages.

A person's name and picture are shown with their comments. Their email address is only shown to the
admin.

### Privacy policy and terms

The server has a privacy policy at `/privacy` and terms of use at `/terms`, linked where people sign in.
Google and Facebook ask for these addresses when you set up sign-in with them. Set `OPERATOR_NAME` and
`OPERATOR_CONTACT` so the pages say who runs the server and how to reach you: people are told to write there
to get a copy of their data or have their account removed. The pages describe what Oratorium itself does.
Read them before you use them; they are not legal advice. They also promise what only you can keep: serve the
site over HTTPS, and leave a provider's scopes at their default so no more is read than the policy says.

There is no button for removing an account yet. Ask the person to disconnect any fediverse account first, find
their ID in the `account` table, stop the container, make a backup, and run this with `sqlite3
data/oratorium.sqlite`, with the ID in the second line. It empties the person's comments and keeps other people's
replies. Do not delete the `account` row itself: that would take other people's replies with it.

```sql
CREATE TEMP TABLE gone (id TEXT);
INSERT INTO gone VALUES ('THE-ACCOUNT-ID');
SELECT 'images/' || id || CASE content_type WHEN 'image/svg+xml' THEN '.svg' ELSE '.webp' END
  FROM image WHERE account_id IN (SELECT id FROM gone);
BEGIN;
DELETE FROM fedi_status WHERE comment_id IN (SELECT id FROM comment WHERE account_id IN (SELECT id FROM gone));
UPDATE comment_version SET markdown = '', html = '', rating = NULL
  WHERE comment_id IN (SELECT id FROM comment WHERE account_id IN (SELECT id FROM gone));
UPDATE comment SET share = 0, removed_at = coalesce(removed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  WHERE account_id IN (SELECT id FROM gone);
DELETE FROM image WHERE account_id IN (SELECT id FROM gone);
DELETE FROM identity WHERE account_id IN (SELECT id FROM gone);
DELETE FROM session WHERE account_id IN (SELECT id FROM gone);
DELETE FROM login WHERE account_id IN (SELECT id FROM gone) OR connect_account_id IN (SELECT id FROM gone);
DELETE FROM site_owner WHERE account_id IN (SELECT id FROM gone);
DELETE FROM page_follow WHERE account_id IN (SELECT id FROM gone);
DELETE FROM push_choice WHERE account_id IN (SELECT id FROM gone);
DELETE FROM push_device WHERE account_id IN (SELECT id FROM gone);
DELETE FROM fedi_link WHERE account_id IN (SELECT id FROM gone);
UPDATE account SET display_name = 'Removed', email = NULL, avatar_at = NULL, remote_url = NULL, role = 'user',
  blocked_at = NULL, blocked_note = NULL, last_seen_at = NULL WHERE id IN (SELECT id FROM gone);
COMMIT;
VACUUM;
```

Then delete the picture files it listed and `avatars/THE-ACCOUNT-ID.webp`, and start the container again.
The backup still holds what you removed, so delete it when all is well.
Someone whose replies were read from the fediverse should delete them there first, or they may be read again.

### Notifications

Signed-in people can get push notifications about comments. Oratorium sends them itself, so a site needs
nothing beyond the embed code. Tapping one opens the comment on the site's own page. Each person is told
about:

- replies in threads they started or wrote in;
- new comments on pages they follow. Commenting on a page follows it, and anyone signed in can press
  **Follow this page** by the comments, also before the first comment;
- every comment on the sites they own, also those waiting for approval, which lead to the approval page.
  This does not depend on the site's setting for email. An admin who wants it has to be added as an owner.

A held comment is only told to owners; the others hear of it once, when it is approved. Edits are not told
about, except to owners when an edit has to be approved. Replies read from the fediverse count like any
other comment. Nobody is told about their own comments. One person gets at most 40 an hour.

Browsers only let the comment server's own address ask for permission, so turning notifications on opens a
small window there. Turned on by the comments, it covers that site; turned on under **Notifications** in
the admin, which is open to everyone who can sign in, it covers every site on the server. That page also
lists the devices and the followed pages, chooses what to be told about, and sends a test. Signing out
turns off what was turned on from that sign-in. A sign-in lasts 90 days; when it runs out, a last
notification says so, and turning them on again takes a new sign-in. A browser tells one person at a time:
turning notifications on as someone else ends them for the one before.

- iPhones and iPads (iOS 16.4 or later) only allow it from the Home Screen: open
  `/admin/notifications` on the comment server, add it to the Home Screen, open it there and sign in.
- `PUBLIC_URL` has to be HTTPS (or `localhost`), and the server has to reach the browsers' push services
  (Google, Mozilla, Apple, Microsoft). The text is encrypted for the browser; the service sees when
  something is sent, but not what.
- The key pair that identifies the server is made at the first start and kept in `push-keys`. If it is
  lost, everyone has to turn notifications on again.

### Mastodon and the fediverse

Add a provider of the kind **Mastodon** and people can sign in with an account on any server that
speaks the Mastodon API. It needs no client id:
the person types their server or their handle, and Oratorium introduces itself to that server the
first time someone from there signs in. Someone who signed in another way can connect such an account
from the widget, and disconnect it again; disconnecting hands the access back to their server. Before
anything is connected, whoever signed in at the fediverse server is shown, on Oratorium's own page,
which account is about to be connected to which person on which site, and has to agree. The same
signed-in widget that asked then has to collect it. Disconnecting stops the posting; the account can
still be used to sign in, and doing so connects it again.

A person with a connected account gets a box under the comment field, ticked from the start: **Also
post from @them@their.server**. With it ticked, the comment goes out as a post from their own account:
the stars if the site asks for them, the text without formatting, and the page's address. So a comment
on a page is also a way to tell one's followers about that page.

- A site can add up to five hashtags to these posts and say which language they are in (Sites, "Hashtags
  on fediverse posts"). The hashtags go last, on new comments and not on replies, and one the writer
  already used is not repeated. Without a language, each writer's own server decides. A change applies to
  new posts, and to an older one the next time its comment is saved.
- A comment that is held goes out when it is approved. An edit changes the post, and deleting the
  comment deletes the post. Hiding a comment afterwards does not take its post down.
- A reply on the page mentions the author of the top comment it sits under, and is threaded under that
  comment's post when both are on the same server. This is also so when it answers another reply
  there. Replies to a comment that was never posted stay on
  the page.
- Posting is tried three times within twenty seconds and then given up; the comment stays on the page
  and the person is not told. A post cut short by a restart is sent within the hour after.
- After disconnecting, posts already made stay where they are: a later edit or deletion of the comment
  no longer reaches them.
- A post deleted on the fediverse is not posted again; its comment stays on the page.
- Replies made on the fediverse to such a post show under the comment, with the author's name linking
  to their profile. They follow the site's rule for holding comments, their edits become versions, and
  they disappear when deleted there. Only public and unlisted replies are read; pictures are not
  copied.
- A reply written on another server than the one the post is on is fetched from that other server
  before it is shown, so a server cannot put words in the mouth of someone elsewhere. Many servers,
  mastodon.social among them, refuse some of these requests when they are not signed; those are asked
  through their public Mastodon API instead, and only a server that refuses both has its replies left
  out. One that cannot be confirmed yet, because its server is away or the reply it answers has not arrived, is tried again after ten
  minutes, an hour and then daily. Whether such a reply was deleted is also asked of its own server,
  even while the server the post is on keeps listing it.
- Replies to the posts of a blocked person are not read.
- At most 200 replies are kept under one post and 500 a day are taken from one server. A server may
  list fewer than 200: Mastodon lists at most 60 replies, 20 levels deep, to a reader without a
  token, so later replies to a busy post do not show. When a post is deleted on the fediverse the
  comment stays, but its replies there are no longer followed.

The widget runs inside the pages of the sites you add, and a signed-in person's session is kept in
that page. A site's own scripts can therefore comment as the people signed in there, and with a
connected account that includes posting from it. Add only sites whose pages you trust.

Oratorium asks for two permissions: to see the profile, and to post (`profile` or `read:accounts`, and
`write:statuses`). It never reads timelines, follows or messages. The access token stays on the server
and is never sent to the page.

A server of another make works if it answers these the way Mastodon does: `POST /api/v1/apps`,
`/oauth/authorize` and `/oauth/token` with PKCE, `GET /api/v1/accounts/verify_credentials`, `POST`,
`PUT` and `DELETE` on `/api/v1/statuses`, and, without signing in, `GET /api/v1/statuses/:id` and
`GET /api/v1/statuses/:id/context`. `/api/v2/instance` and `/oauth/revoke` are used when they are
there. Mastodon forgets an app nobody has used for a day, so every six hours Oratorium asks
`/oauth/token` for a `client_credentials` token before using what it remembers, and introduces itself
again when the answer is `invalid_client`; any other answer counts as still known.

Oratorium is not a fediverse server itself. It reads replies by asking the server the post is on:
every five minutes during the first day, every half hour during the first week, four times a day
during the first month and then daily until the post is half a year old. A reply can therefore take a
few minutes to show.

## Who can do what

| Role       | Can                                                                                 |
| ---------- | ----------------------------------------------------------------------------------- |
| Commenter  | Write, reply, edit and delete their own comments, change their shown name.          |
| Site owner | Approve, hide and show comments on their sites, on the page or in the queue.        |
| Admin      | Everything: sites, providers, people, blocking and unblocking, making others admin. |

A hidden comment disappears for readers but stays visible to its author, marked as hidden. A blocked
person can still read and sign in but cannot write, edit or upload.

## What it does with what people write

- Markdown is turned into HTML on the server only, then cleaned with DOMPurify against a short list of
  allowed tags. Typed HTML is shown as text. Links get `rel="nofollow ugc"`.
- Pictures can only be ones uploaded here. Photos are re-encoded to WebP, which also drops location
  data. SVG drawings are allowed: scripts, event handlers, links and outside references are removed
  with DOMPurify when they are uploaded, and they are served with a policy that forbids scripts.
- Markdown and drawings are processed on a separate thread with a one-second limit, so input made to be
  slow cannot hold up the server: such a comment is shown as plain text and such a drawing is refused.
  Drawings over 300 kB, very wide tables and very deep nesting are turned away before that. Photos must
  be JPEG, PNG, WebP, GIF or AVIF, told apart by their first bytes, at most 50 megapixels (16 for
  AVIF). Each is converted in a short-lived process of its own, one at a time, so its memory is
  given back when it ends and it is the first to go if memory runs out; a large photo can need 600 MB for a moment. A long animation keeps only its first picture.
- Limits per person: 8 comments or edits a minute and 150 a day (1 MB of text a day), 40 previews and
  20 uploads a minute (one at a time; the widget sends several pictures one after another), and three seconds of processing a minute. Sign-in starts are limited per
  visitor address, and notices to owners to 20 an hour per site.

## Settings

| Variable           | Default                 | Meaning                                                                                      |
| ------------------ | ----------------------- | -------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`       | `http://localhost:3000` | The server's own address.                                                                    |
| `DATA_DIR`         | `/data` in the image    | Where everything is stored.                                                                  |
| `PORT`             | `3000`                  | Port to listen on.                                                                           |
| `SMTP_URL`         | none                    | Mail server for notices to site owners.                                                      |
| `MAIL_FROM`        | `no-reply@` your host   | Sender of those notices.                                                                     |
| `IMAGE_QUOTA_MB`   | `100`                   | Room for pictures per person.                                                                |
| `SOURCE_URL`       | this repository         | Where the source link points.                                                                |
| `OPERATOR_NAME`    | none                    | Who runs the server, shown on `/privacy` and `/terms`.                                       |
| `OPERATOR_CONTACT` | none                    | Email or web address for questions about those pages. Public.                                |
| `DEV_LOGIN`        | off                     | `1` adds a test sign-in and a `/demo` page. Not for real use.                                |
| `DEV_FEDIVERSE`    | none                    | With `DEV_LOGIN=1`: the address of a test server to sign in at over plain HTTP, see Develop. |

## Develop

Node 24 (22.18 or later works) and pnpm.

```bash
pnpm install
```

```bash
pnpm build
```

```bash
DEV_LOGIN=1 pnpm dev:backend
```

```bash
node tryouts/seed.mjs http://localhost:3000 "$(cat apps/backend/data/setup-token)"
```

Then open `http://localhost:3000/demo` and `http://localhost:3000/admin/`. The test sign-in asks for a
name; `Fredrik` is the admin the seed made and `Anna Lind` owns one site.

To try the fediverse parts without a real account, `node tryouts/mastodon.mjs` starts a pretend
Mastodon server on port 3999. Start the backend with `DEV_FEDIVERSE=http://localhost:3999` as well,
add a provider of the kind Mastodon, and type `localhost:3999` as the server when signing in.
`http://localhost:3999/` lists what was posted and lets you answer it.
`node tryouts/fediverse.cjs http://localhost:3000 http://localhost:3999` walks through it in a browser.
`node tryouts/push.cjs http://localhost:3000` turns notifications on with a pretend push service. All three
walk-throughs expect a freshly seeded data folder of their own.

`pnpm check` and `pnpm test` run the type checks, the linter and the tests. Changes go to the `develop`
branch as pull requests; `main` is what the published image is built from.

## Licence

AGPL-3.0-or-later. If you run a changed copy for others, give them its source: set `SOURCE_URL`.
