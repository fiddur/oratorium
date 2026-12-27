# Oratorium

**A small comment server you run yourself.** One server gives any number of web pages a comment section:
a Ghost blog, a recipe site, a static page. Readers sign in with a provider you choose and write in
markdown with a live preview and pictures.

<p align="center">
  <img src="docs/images/thread.jpg" width="720" alt="A comment section: an average of the stars, comments with stars, bold text and a picture, and replies from the author" />
</p>

**See it in use:** the comments under
[a recipe on byggvir.hokasgard.se](https://byggvir.hokasgard.se/r/pepparkakor) (in Swedish).

## What you get

- **One script tag on the page.** About 18 kB compressed (brotli; 20 kB with gzip), no trackers and no
  cookies. The comments take the page's font and colours, in English or Swedish.
- **Sign-in you choose.** Anything that speaks OpenID Connect (Google, Microsoft, GitLab, Keycloak,
  Authentik), Facebook, and Mastodon-compatible servers. One button per provider you switch on.
- **Markdown with a live preview and pictures.** Replies one level deep. Every edit is kept (up to 30 per
  comment), and readers can open the earlier versions.
- **Reviews with stars**, for the sites that want them, with the average above the comments.
- **Moderation that fits the site.** Publish right away, hold a person's first comment, or hold everything.
  Site owners approve and hide comments on the page itself. The admin can block a person.
- **Notifications and the fediverse.** People can get push notifications about replies and pages they
  follow. A comment can also go out as a post from the writer's own Mastodon account, and replies made
  there show under it.
- **Yours to run.** One container (amd64), one SQLite file.

<p align="center">
  <img src="docs/images/compose.png" width="49%" alt="The preview of a comment being written, with bold text, a list, a link, a quote and five stars" />
  <img src="docs/images/history.png" width="49%" alt="The edit history of a comment, showing what was added" />
</p>

<p align="center">
  <img src="docs/images/owner.png" width="39%" alt="Waiting comments as the admin sees them on the page, with Approve, Hide and Block" />
  <img src="docs/images/queue.png" width="59%" alt="The queue in the admin, with two comments waiting for approval" />
</p>

[![The comment field under a recipe on a Byggvir site, in Swedish, with Mastodon and Google buttons](docs/images/byggvir.png)](https://byggvir.hokasgard.se/r/pepparkakor)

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

Save that as `docker-compose.yml`, put the address people will use in `.env`, start it, and put it behind
a proxy that speaks HTTPS:

```bash
mkdir -p data && sudo chown 1000:1000 data
```

```bash
echo 'PUBLIC_URL=https://comments.example.org' > .env
```

```bash
docker compose up -d
```

```bash
docker compose logs oratorium | grep 'No admin yet'
```

The last command prints a one-time setup link. Open it, add your first sign-in provider, and sign in
through it: that makes you the admin. Then add a site under **Sites** and copy its embed code.

What the proxy has to do, the settings and backup are in [docs/hosting.md](docs/hosting.md).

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

`data-page` is your own lasting ID for the page. Leave it out to use the page's canonical address.
Styling, Ghost and reviews with stars are in [docs/embedding.md](docs/embedding.md).

## Documentation

| Guide                                       | What it covers                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| [Hosting](docs/hosting.md)                  | The proxy, settings, what is stored and backup, removing an account.      |
| [Embedding](docs/embedding.md)              | The snippet, Ghost, colours and language, reviews with stars.             |
| [Sign-in](docs/sign-in.md)                  | Providers, and how a sign-in is kept to the page that asked for it.       |
| [Moderation and safety](docs/moderation.md) | Roles, holding comments, what is done with markdown and pictures, limits. |
| [Notifications](docs/notifications.md)      | Who is told about what, and what phones need.                             |
| [The fediverse](docs/fediverse.md)          | Signing in and posting with Mastodon, and reading replies from there.     |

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
`node tryouts/push.cjs http://localhost:3000` turns notifications on with a pretend push service, and
`node tryouts/mail.cjs http://localhost:3000` sets up email with a pretend mail server. All four
walk-throughs expect a freshly seeded data folder of their own.

`pnpm check` and `pnpm test` run the type checks, the linter and the tests. Changes go to the `develop`
branch as pull requests; `main` is what the published image is built from.

## Licence

AGPL-3.0-or-later. If you run a changed copy for others, give them its source: set `SOURCE_URL`.
