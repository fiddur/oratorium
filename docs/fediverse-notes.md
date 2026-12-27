# Oratorium and the fediverse: options and suggestions

Copied on 25 December 2026 from the notes kept during the rebuild. See `docs/handover.md`. The sections before “Decided for the first fediverse step” are options that were weighed, not what was built; for what was built, `docs/fediverse.md` is the authority.

## Commenting with a fediverse account

A person with a fediverse account does not have to copy an address or an ID. There are two comfortable ways, and they suit different people.

- **Sign in with the account and write on the page.** The comment is written in Oratorium’s own editor and carries their fediverse name, handle and picture. It is stored by Oratorium and does not appear on their own profile.
- **Reply from their own server.** A button under the thread asks for their handle once, remembers it, and sends them to their server with the page already loaded and the reply box open. The reply is a real post of theirs and arrives on the page a moment later.

Pasting the page address into their server’s search and replying there also works, as the fallback that needs nothing from Oratorium’s interface.

## Four ways to take part

| Way                         | Written where   | What the commenter does                               | On their own profile | Their server needs                                        | Work in Oratorium                                            |
| --------------------------- | --------------- | ----------------------------------------------------- | -------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| Sign in with the account    | On the page     | Types their server once, approves a read-only sign-in | No                   | Mastodon-style sign-in, or OpenID Connect                 | Small: one more provider kind                                |
| Reply from my server        | On their server | Types their handle once, lands in a reply box         | Yes                  | An address that opens a remote post for reply             | Small, once ActivityPub is in                                |
| Post on my behalf           | On the page     | Lets Oratorium post for them                          | Yes                  | Mastodon client API: find a post by address, post a reply | Medium, and it asks for write access, which many will refuse |
| Paste the address in search | On their server | Copies the page address, searches, replies            | Yes                  | Fetching a post by address                                | None beyond ActivityPub itself                               |

The first row works without ActivityPub in Oratorium. The other three need Oratorium to receive replies over ActivityPub.

## What Oratorium would implement

Oratorium becomes a small ActivityPub server in which each site is an account and each page is a post that can be replied to. The page does not have to be announced anywhere first.

- **A site account**, for example `@byggvir@comments.example.org`, with WebFinger discovery and signed requests. Fedify has a Fastify adapter and a worked example of replies shown as comments.
- **A post object per page**, created the first time the page is seen. Its link points at the real page, and it lists the thread as its replies.
- **Receiving.** A public reply to the page, or to a comment on it, becomes a comment in the same thread, marked with the server it came from. An edit on the remote side adds a version to the history. A remote delete removes the comment.
- **Sending.** Comments written on the page go out as replies from the site account, so people following the thread elsewhere see them. This half can come later.
- **The “Reply from my server” button.** It looks up the handle with WebFinger, reads the address that server gives for interacting with a remote post, and opens it with the page’s post object. Mastodon calls this address `authorize_interaction`.

Only public and unlisted replies are shown. Followers-only and direct messages are ignored.

## What Aurboda needs

Aurboda is getting Mastodon’s “interact from your own server” flow, and that is the only part the “Reply from my server” route asks of it. Its repository already shows accounts with WebFinger, signed and queued delivery through Fedify, replies, and reading a remote post’s replies.

| Route                            | Aurboda needs                                                                                                                                                                                                          | State                                                                                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Reply from my server             | A WebFinger link of type `http://ostatus.org/schema/1.0/subscribe` whose template opens a remote post for reply; the reply delivered as a public `Create` of a `Note` with `inReplyTo`, addressed to the post’s author | Being added                                                                                              |
| Paste the address in search      | Fetching a post by address, following the page’s `<link rel="alternate" type="application/activity+json">` when the page itself is plain HTML                                                                          | Not checked                                                                                              |
| Sign in with the account         | To act as a sign-in provider: either OpenID Connect, which Oratorium supports from the first version, or Mastodon’s app registration and `verify_credentials`                                                          | Not found in the repository; Aurboda signs people in through other providers but does not seem to be one |
| Seeing the thread inside Aurboda | Nothing new: Oratorium’s page object lists its replies, which Aurboda already reads on demand                                                                                                                          | Works once Oratorium serves it                                                                           |

If Aurboda became an OpenID Connect provider, it could be added to Oratorium as an ordinary sign-in button with no fediverse work on either side.

## Webmention, the modern linkback

Webmention is the W3C standard that replaced pingbacks and trackbacks, and it is independent of ActivityPub. Another site tells Oratorium “this page of mine links to that page of yours”.

- Oratorium fetches the other page and accepts the mention only if the link is really there.
- It checks again now and then, and drops the mention when the link is gone.
- Mentions are listed under the thread as “Mentioned on”, with the other page’s title and a short excerpt, separate from comments.
- The host page needs one `<link rel="webmention">` line in its own HTML. Byggvir can write it itself; Ghost takes it in the theme or in code injection. The embed script cannot add it, because other sites read the page without running scripts.
- Bridgy can turn replies on Mastodon and Bluesky into Webmentions, for sites that do not want Oratorium to speak ActivityPub.

## Ghost has its own fediverse account

Ghost 6 gives each publication its own ActivityPub account and sends every post to its followers. Replies to those posts show up for the publisher inside Ghost Admin, and as far as could be found they are not shown as public comments under the post.

A Ghost blog with that switched on and Oratorium federating too would have two fediverse identities for one post. One has to be chosen per site: Ghost’s account for reach, with Oratorium’s federation off for that site, or Oratorium’s account for replies that land in the thread. Byggvir has no such conflict.

## Moderation with open federation

Federated replies skip the sign-in step, so the existing tools carry more weight.

- “Hold the first comment from each new person” applies to remote people in the same way.
- Blocking works on a person and, new for federation, on a whole server.
- Every incoming request must be signed, and its sender is fetched and checked.
- Remote text goes through the same cleaning as local comments, and remote pictures are linked or copied by a rule the admin sets.

## Reviews with a rating, posted from the reviewer’s own account

A review written on the recipe page can also go out as an ordinary post from the reviewer’s own fediverse account, and replies to that post can come back as threaded comments. This needs no ActivityPub in Oratorium and no account for the recipe site: it uses the Mastodon client API of the reviewer’s server.

1. The person signs in to Oratorium with their fediverse account and allows it to post for them (scope `write:statuses`).
2. They write a review on the recipe page and pick a rating. A box, ticked by default, says the review is also posted from their account.
3. Oratorium stores the review as a top-level comment with the rating, and posts the text, the stars as plain text and the recipe link through `POST /api/v1/statuses` on their server. It keeps the address of that post.
4. Oratorium reads `GET /api/v1/statuses/:id/context` for that post from time to time and shows public replies as threaded comments under the review, with a link to each original.
5. Someone signed in with Google writes the same kind of review. It stays on the page only.

| Part      | What it has to do                                                                                                                                                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oratorium | A fediverse sign-in kind where the person types their server. A rating on top-level comments, one review per person per page. Posting, editing and deleting the mirrored post. Reading the replies and applying the site’s moderation to them. A summary of ratings per page. |
| Aurboda   | Serve the part of the Mastodon client API used here: app registration, the OAuth screens, `verify_credentials`, creating and editing a post, and `context`.                                                                                                                   |
| Byggvir   | Show the comment section, and read the rating summary from Oratorium to show stars on recipe cards and in the recipe’s structured data.                                                                                                                                       |

Limits to design around:

- **There is no rating in ActivityPub.** On the fediverse the stars are text in the post. The number lives only in Oratorium.
- **Replies are read, not received.** Without a token Mastodon returns at most 60 replies, 20 levels deep, for a public post. With the reviewer’s own token the limit is 4,096, but that needs the `read:statuses` permission, which Oratorium does not ask for. Replies arrive with a delay, and only those the reviewer’s server knows about.
- **People who reply on the fediverse did not choose to appear on a recipe page.** Show only public replies, link back to each one, mark links `nofollow`, drop a reply when it is deleted at the source, and let the site’s hold and hide rules apply to them.
- **A reply written on the page** by a fediverse account can be posted as a reply from that account. A reply written by a Google account stays on the page.
- **Oratorium holds a token that can post as the person.** Ask for `write:statuses` and `profile` only, keep the token on the server, and let the person disconnect.

Reviews belong in Oratorium, not in Byggvir. Sign-in, moderation, edit history and this fediverse link are already there or planned there, and a Ghost blog can use the same thing. Byggvir keeps a cached copy of each recipe’s rating summary so it can sort and filter by it.

In this model the recipe site needs no fediverse account of its own. Blog engines that federate (Ghost, WordPress with the ActivityPub plugin, WriteFreely) do post under the site’s own account, and authors commonly boost those posts from their personal account so that anyone sees them. A recipe site with no followers gains little from that; a post from a person, with their own words and the link, reaches people directly.

## Decided for the first fediverse step

Oratorium does not become an ActivityPub host in this step. It posts and reads through the Mastodon client API of each commenter’s own server.

- A comment or review written by someone signed in with a fediverse account also goes out as a post from that account, when their server offers the API. A box, ticked by default, lets them keep it on the page only.
- A reply written on the page goes out as a reply to the mirrored post.
- Ghost blogs use Oratorium the same way. Ghost’s own fediverse account is not used; the author posts a shorter comment by hand through Oratorium.
- This is built after the first release from `main`.

### A site account that posts mention

A site could have its own fediverse account, and every mirrored post could mention it. The post and its replies would then be delivered to that account instead of being fetched. That only works if something hosts the account: an inbox, signed requests and WebFinger, which is the ActivityPub receiving step.

|                                         | Reading through the API     | A mentioned site account            |
| --------------------------------------- | --------------------------- | ----------------------------------- |
| Replies to posts made through Oratorium | Yes, fetched every so often | Yes, delivered at once              |
| Replies the reviewer’s server never saw | No                          | Yes, while the mention is kept      |
| Posts about the page made elsewhere     | No                          | Only if the author adds the mention |
| What Oratorium has to host              | Nothing new                 | An ActivityPub account per site     |
| Seen in the post                        | Nothing                     | The site’s handle in the text       |

No fediverse-wide search finds posts by the link they contain, so fetching cannot discover posts that were not made through Oratorium. Webmention does not fetch either: the other site announces itself and Oratorium checks the claim once. The site account stays a later step, worth it once reply counts or missing replies become a problem.

## The first step as built

Oratorium signs people in at their own Mastodon-compatible server, posts a comment from their account when they leave the box ticked, and reads replies back by asking that server. It is not a fediverse server and holds no actor.

The code came in with pull request [fiddur/oratorium#37](https://github.com/fiddur/oratorium/pull/37), merged into `develop`. `docs/fediverse.md` has the same description for people who run a server.

| Part                       | How it works                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in                    | A provider of the kind Mastodon, with no client id. The person types a server or handle; Oratorium registers itself there once. Permissions asked: the profile and posting.                                                                                                                                                                                                   |
| Connect                    | Someone signed in with Google or another provider can connect a fediverse account from the widget, and disconnect it, which revokes the token. Before anything is attached, Oratorium’s own page shows whoever signed in which account is about to be connected to which person on which site, and waits for them to agree; the signed-in widget that asked then collects it. |
| Posting                    | A box under the comment field, ticked from the start: “Also post from @name@server”. The post is the stars, the plain text and the page address.                                                                                                                                                                                                                              |
| Held comments              | Posted when approved, not before.                                                                                                                                                                                                                                                                                                                                             |
| Edit and delete            | An edit changes the post; deleting the comment deletes the post.                                                                                                                                                                                                                                                                                                              |
| Replies on the page        | Posted as a reply on the same server, or as a post that mentions the author across servers.                                                                                                                                                                                                                                                                                   |
| Replies from the fediverse | Read from the server the post is on: every 5 minutes the first day, every 30 minutes the first week, four times a day the first month, daily to half a year. They follow the site’s rule for holding comments.                                                                                                                                                                |
| Trust                      | A reply from another server is fetched from that server before it is shown, so the server that relays it cannot invent or alter it. Replies from servers that refuse unsigned requests are left out.                                                                                                                                                                          |
| Ratings                    | One to five stars on top-level comments, per site, with an average above the comments. Merged to `develop`.                                                                                                                                                                                                                                                                   |

Not built in this step: an actor for the site or its pages, Webmention, searching for other posts about a page’s address, and pictures in posts.

None of it has been tried against a real server yet, Aurboda included. A server works if it answers `POST /api/v1/apps`, `/oauth/authorize` and `/oauth/token` with PKCE, `GET /api/v1/accounts/verify_credentials`, `POST`, `PUT` and `DELETE` on `/api/v1/statuses`, and without sign-in `GET /api/v1/statuses/:id` and `GET /api/v1/statuses/:id/context`.

## Suggested order of work

Written before the decision above. Steps 1 and 2 and the ratings are done; step 2 was built with permission to post as well, not read-only.

1. **First version as mocked.** Sign-in through the configured providers, threads, history, moderation. Each comment records where it came from and each person whether they are local or remote, so later steps need no data change.
2. **Sign in with a fediverse account.** One more provider kind: the commenter types their server, Oratorium registers itself there and asks for read-only access to the profile.
3. **Webmention.** Receiving, checking and listing mentions.
4. **ActivityPub, receiving.** Site accounts, page objects, incoming replies, edits and deletes, the “Reply from my server” button, blocking a server.
5. **ActivityPub, sending.** Local comments go out as replies from the site account, and a site can announce new pages to its followers.

Steps 2 and 3 are each small. Steps 4 and 5 together are roughly as much backend work as the first version.

Reviews posted from the reviewer’s own account fit between steps 2 and 3: they build on the fediverse sign-in and need neither Webmention nor ActivityPub in Oratorium. Ratings on their own, without any posting, can come before all of it.

## Open questions

- [x] When a comment written on the page goes out, is it posted by the site account with the commenter’s name in the text, or does every commenter get a small account of their own?
- [x] For a Ghost blog, which account speaks for the post: Ghost’s or Oratorium’s?
- [ ] Does Mastodon accept a page whose ActivityPub link points at a different host (the page on the recipe site, the object on the comment server)? This decides whether pasting the page address in search works; it needs a test against a real server.
- [ ] Are replies to a self-hosted Ghost post readable from outside, so Oratorium could show them?
- [ ] Are pictures in remote replies copied to Oratorium or linked from their own server?
- [ ] Should Aurboda become an OpenID Connect provider, so its accounts can sign in on the page?

## Sources

Found by web search on 24 December 2026; the Aurboda rows come from reading its repository. The `authorize_interaction` and WebFinger template details are from memory and should be checked against Mastodon’s documentation before building.

- [Fedify tutorial: a blog with federated replies as comments](https://fedify.dev/tutorial/astro-blog)
- [Fedify talk at FOSDEM 2026](https://fosdem.org/2026/schedule/event/fedify)
- [Mastodon API: statuses and their context](https://docs.joinmastodon.org/methods/statuses/)
- [Ghost: building ActivityPub](https://activitypub.ghost.org/its-a-live-demo-what-could-possibly-go-wrong/)
- [TechCrunch on Ghost 6 and the open social web](https://techcrunch.com/2025/08/05/substack-rival-ghost-connects-to-the-open-social-web-with-its-latest-public-release)
- [Ghost forum: federation on a self-hosted install](https://forum.ghost.org/t/unable-to-follow-any-mastodon-account/60128)
- [Mastodon API: statuses](https://docs.joinmastodon.org/methods/statuses/), [apps](https://docs.joinmastodon.org/methods/apps/) and [OAuth scopes](https://docs.joinmastodon.org/api/oauth-scopes/), read 2026-12-25 for the posting scope, the reply limits and the `profile` scope
