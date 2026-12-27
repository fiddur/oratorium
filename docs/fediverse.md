# Mastodon and the fediverse

How it works for the people who run a server. The reasoning behind it is in
[fediverse-notes.md](fediverse-notes.md).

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
