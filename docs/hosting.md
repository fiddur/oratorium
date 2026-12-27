# Hosting

Oratorium is one container with no database server. Everything it stores is in one folder. The short
version is in the [README](../README.md#run-it); this page has the rest.

- [Start](#start)
- [The proxy in front](#the-proxy-in-front)
- [Settings](#settings)
- [Email](#email)
- [What it stores, and where](#what-it-stores-and-where)
- [Privacy policy and terms](#privacy-policy-and-terms)
- [Removing an account](#removing-an-account)

## Start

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

The image is built for amd64.

```bash
docker compose logs oratorium | grep 'No admin yet'
```

The last command prints a one-time setup link. Open it, add your first sign-in provider, and sign in
through it: that makes you the admin. Then add a site under **Sites** and copy its embed code.

## The proxy in front

The proxy has to do two things besides HTTPS. It must pass the visitor's address on in
`X-Forwarded-For`, replacing whatever the visitor sent: Oratorium trusts one proxy in front of it and
uses that address to limit how often one visitor can start a sign-in. And it must let through request
bodies of 12 MB, or pictures cannot be uploaded. Caddy and Traefik do both as they come. In nginx it is
two lines next to `proxy_pass`:

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
client_max_body_size 12m;
```

Oratorium sends the script for the page as it is, 55 kB. Turn compression on in the proxy to get it down to
about 18 kB.

## Settings

| Variable         | Default                 | Meaning                                                                                                              |
| ---------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`     | `http://localhost:3000` | The server's own address.                                                                                            |
| `DATA_DIR`       | `/data` in the image    | Where everything is stored.                                                                                          |
| `PORT`           | `3000`                  | Port to listen on.                                                                                                   |
| `IMAGE_QUOTA_MB` | `100`                   | Room for pictures per person.                                                                                        |
| `SOURCE_URL`     | this repository         | Where the source link points.                                                                                        |
| `DEV_LOGIN`      | off                     | `1` adds a test sign-in and a `/demo` page. Not for real use.                                                        |
| `DEV_FEDIVERSE`  | none                    | With `DEV_LOGIN=1`: the address of a test server to sign in at over plain HTTP, see [Develop](../README.md#develop). |

The rest is set in the admin, under **Settings**.

## Email

Oratorium can email site owners about new or waiting comments. Fill in your mail server under **Settings**
in the admin, save, and press **Send a test**: it goes to your own address, and if the mail server refuses
it, its answer is shown. Changes count from the next notice, without a restart. With the mail server left
empty, no email is sent. What owners are told about is chosen for each site.

Leave **Check the mail server's certificate** ticked unless the mail server is your own and made its
certificate itself.

The password cannot be read back in the admin, and has to be entered again when the mail server's name
changes. It is stored readable in the database, because the mail server asks for it as it is.

Earlier versions read `SMTP_URL` and `MAIL_FROM` from the environment. If they are still there at the first
start after the update, they are copied into **Settings** once; the log says so, and names any options in
the address that **Settings** has no place for. After that they are not read, and you can remove them.

## What it stores, and where

Everything lives in the one folder mounted at `/data`. The server runs as user 1000 and has to be able
to write there:

| Path                       | What it is                                                                      |
| -------------------------- | ------------------------------------------------------------------------------- |
| `oratorium.sqlite`         | Sites, people, comments with all their versions, provider settings.             |
|                            | Also the tokens of connected fediverse accounts and the mail password: private. |
| `oratorium.sqlite-wal/shm` | SQLite's write-ahead files. They belong to the database; keep them with it.     |
| `images/`                  | Pictures people added to comments, one file each (`.webp` or `.svg`).           |
| `avatars/`                 | A small copy of each person's profile picture.                                  |
| `push-keys`                | The key pair push notifications are signed with. Keep it private.               |
| `setup-token`              | The one-time setup secret. Useless once an admin exists.                        |

Pictures are files, not rows: the database only keeps who uploaded each one, its type and its size.
That keeps the database small and quick to copy. To back up, copy the whole folder while the container
is stopped, or take the database with `sqlite3 data/oratorium.sqlite ".backup backup.sqlite"` and copy
`images/` and `avatars/` beside it.

Each person may store 100 MB of pictures (`IMAGE_QUOTA_MB`).

## Privacy policy and terms

The server has a privacy policy at `/privacy` and terms of use at `/terms`, linked where people sign in.
Google and Facebook ask for these addresses when you set up sign-in with them. Fill in **Who runs this
server** under **Settings** in the admin so the pages say who runs the server and how to reach you: people
are told to write there to get a copy of their data or have their account removed. The pages describe what
Oratorium itself does. Read them before you use them; they are not legal advice. They also promise what only
you can keep: serve the site over HTTPS, and leave a provider's scopes at their default so no more is read
than the policy says.

## Removing an account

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
