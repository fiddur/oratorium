# Handover: continuing Oratorium in another Claude project

Written 25 December 2026, at the end of the session that rebuilt Oratorium. It is for a new Claude
project that has only this repository to go on. `README.md` and the guides in `docs/` say how the
thing works and `CLAUDE.md` holds the code conventions; this file holds what is in neither: where the
work stands, what the owner asked for, how the work was run, and what is left.

## Where it stands

- `main` is the first release: comments, moderation, OpenID Connect and Facebook sign-in, the admin
  pages. Its image is `ghcr.io/fiddur/oratorium:main`. It has neither ratings nor the fediverse
  step.
- `develop` has two more code pull requests, star ratings (36) and the fediverse step (37), plus
  the one that added this file (38). The
  fediverse step was merged after four review rounds; the fourth reviewer approved it for
  `develop` and listed what should be fixed before it goes to `main` (next section).
- No pull request into `develop` or `main` is open, and nothing is waiting on a reviewer. Thirteen
  old bot pull requests against `master` are still open; they concern the old code and are the
  owner's to close.
- When this was written `main` was at `0460261` (pull request 35) and `develop` at `3356af5` (pull
  request 37), with this file's commit to follow.
- Nothing has been deployed by Claude; the owner deploys from the image.

What to do next, in this order:

1. Fix the items in "Before the fediverse step goes to `main`" below, as one pull request.
2. Try the fediverse step against a real Mastodon account and against Aurboda. Until then it has
   only met pretend servers.
3. When the owner says so, fast-forward `main` to `develop` to release ratings and the fediverse
   step. `main` has so far always been an ancestor of `develop`; a merge or squash commit on `main`
   would make the two diverge.

## Before the fediverse step goes to `main`

From the review that approved pull request 37. None of these alters, deletes or misattributes a
comment; each is a way to keep fediverse replies from being read in. All are in
`apps/backend/src/services/fedi-replies.ts` unless noted. The reading pass is started from
`apps/backend/src/server.ts` every minute and takes ten posts at a time. The findings are recorded
only here; the pull request has no review comments on GitHub.

- **Five posts on one server can stall a whole reading pass.** `spent` stops a post once the pass
  has made 60 fetches, also for replies that need no fetch, and the post is then settled as if it
  had been read. Count the pass budget per polled server, let replies written on the polled server
  through when the budget is spent, and do not settle a post that was skipped.
- **Replies of a blocked remote person use up the 500-a-day allowance of the server that was
  asked.** `may_bring` is
  spent before `bring` finds the author blocked, and such replies are retried daily. Check the
  author and the empty text before spending, or spend only when a row was inserted.
- **Twelve older replies whose edit time keeps changing keep newer replies to that post out.**
  An edited known reply from another server than the one asked costs a fetch, two when its author
  is not remembered, and the per-post budget is 12. Take new replies before
  edits, and skip known replies of blocked people before fetching.
- **A relay that got a real reply in first keeps some say over it.** If the reply's own server
  says it is gone but the relay keeps listing it, it stays, because `clearGone` only asks about
  replies no longer listed. The "on host" link of a relayed reply is the relay's `url`, checked
  only for its host (`services/mastodon.ts`, `replyOf`); use the `uri`.
- **Disconnecting while a connect with the same token is waiting leaves a dead connection.**
  The token is revoked and then saved again when the waiting connect is agreed to and collected.
  This one is in `routes/auth.ts` (`connecting` and the `drop` closure), `services/fediverse.ts`
  (`dropLink`, `handBack`) and `routes/thread.ts` (`DELETE /api/me/fediverse`).
- **Tests are missing** for: the fetch budgets per post and per pass, not reading the posts of a
  blocked person, handing back the earlier token on a second callback, an error from a reply's own
  server not counting as gone, the 500-a-day allowance, the checks of `attributedTo` and of the
  document `id`, and handing back the old token when a connection is replaced. The code behaves
  correctly in each case by the reviewer's scripts.

## What Oratorium is for

A stand-alone, self-hosted comment server that attaches a comment section to any web page, in the
way Disqus does. It replaces the old `some-comments` and the event-sourced `oratorium` experiment
and is not compatible with either. The owner runs one instance and uses it on Ghost blogs and on
the byggvir recipe site.

What the owner asked for, in the order it came:

- SQLite storage, one level of threading, and an edit history anyone reading the comment can see.
- A markdown editor with preview and pictures by drag and drop, with the script on the host page
  kept light.
- Sign-in through OpenID Connect, one button per provider the admin sets up, at least Google and
  Facebook.
- A site owner can hide a comment; the admin can block a person.
- SVG pictures allowed, cleaned of scripts.
- A Dockerfile and compose file so it deploys like the owner's other services (byggvir,
  sage-burner, aurboda), with storage stated plainly.
- Top-level reviews with a star rating, for byggvir.
- Fediverse: sign in with a Mastodon account, post a comment from the person's own account with a
  box that is ticked from the start, and show replies made on the fediverse under the comment.
  Oratorium is not an ActivityPub host in this step. The owner's own fediverse server is Aurboda,
  which is not a full Mastodon but can implement the parts needed.

All of this is built. The first five groups and the container are released on `main`; ratings and
the fediverse step are on `develop`.

## Repository, branches and image

- `fiddur/oratorium`, public. `apps/backend` (API, sign-in pages, serves the widget and admin),
  `apps/embed` (the widget), `apps/admin`, `packages/shared`, `tryouts/` (seed and browser
  walk-throughs).
- `develop` takes pull requests. `main` is the release; a push to either builds
  `ghcr.io/fiddur/oratorium:develop` or `:main` (public, amd64 only).
- The default branch is `main`. `master` still exists and holds the old code; the thirteen bot
  pull requests point at it.
- Deploy: the compose file in the README, one folder mounted at `/data` and writable by user 1000.
  It holds the SQLite file, pictures and avatars. The setup token for the first admin is printed
  in the log.
- Rate limits per visitor address trust exactly one proxy in front of Oratorium.

## How the work was run

These were the owner's standing instructions; carry them over.

- Every change goes to `develop` as a pull request. Nothing goes to `main` until the owner says so.
- Each pull request is reviewed by a fresh, independent reviewer agent that has not seen the code,
  told to be sceptical and to verify by running code. It is merged (squash) only after such a
  reviewer approves and CI is green on the head commit. When a reviewer asks for changes: fix,
  push, and start a new fresh reviewer with the earlier findings listed.
- Before pushing: `pnpm fix`, `pnpm check`, `pnpm test`, `pnpm build`, and when a reader-facing
  flow changed, `tryouts/widget.cjs` and `tryouts/fediverse.cjs` on freshly seeded data folders.
- `main` is released, so migrations must be additive. Never regenerate a migration that has been
  merged; a migration that exists only in an open pull request may be regenerated.
- The owner wants short answers and does not want to be asked for permission for work inside the
  cloud session.

## The fediverse step

`docs/fediverse-notes.md` is the full discussion: the ways a fediverse account can take part,
what Oratorium and Aurboda would each need, Webmention, and the order of work. In short:

- **Decided:** Mastodon API only. Sign in at any server that speaks it, post from the person's own
  account, read replies back by asking that server (no token needed for that). No actor, no inbox.
- **Why no ActivityPub host yet:** the owner's flow, a review written on the page and tooted from
  their own account, needs none. A site or page account that people mention would need an inbox,
  so that idea is the ActivityPub-host option. It is the later step, worth it if replies go
  missing or a thread passes what a server lists without a token.
- **What polling cannot do:** find posts about a page that were not made through Oratorium. No
  fediverse-wide search finds posts by the link they contain.
- **Later step, not started:** a site or page actor with an inbox, Webmention, a "reply from my
  server" button for people who do not want to sign in.

What a server must answer for the built step is listed in `docs/fediverse.md`. That list is what
Aurboda has to implement to work with it.

## Not tried, and known gaps

- Sign-in with a real Mastodon account works on the owner's site. GoToSocial and Aurboda are untried,
  and nothing here records that a comment has gone out as a post from a real account or that replies
  to one have been fetched: that part ran against the pretend servers in
  `apps/backend/src/testing/mastodon.ts` and `tryouts/mastodon.mjs`. Things that rest on reading
  Mastodon's source rather than on running it: that the same token is handed out again for the same
  app and account, the `client_credentials` check of an app registration, and the limit of 60 replies
  listed without a token.
- Real Google sign-in works on the owner's site. Facebook sign-in is untried; it ran against a
  stand-in provider.
- The Ghost snippet in `docs/embedding.md` is untried on a real Ghost site.
- Access tokens for connected fediverse accounts are stored in the database as they are.
- The widget is 20 kB with gzip (18 kB with brotli, the figure in the README); the first aim was
  about 10. Loading the editor only when someone
  starts writing would be the way down.
- Push notifications were delivered through Mozilla's real push service to a scripted receiver, and shown
  in Chromium with a pretend subscription. No real phone has been used; the iPhone route (Home Screen,
  then sign in there) rests on documentation.
- The admin comment page does not show the thread around a comment or its history.

Remarks from reviews that were left for later:

- Approving a held comment does not name the version the moderator saw, so an edit landing between
  page load and click is approved unseen.
- The first commenter on a new page sets the title and address the moderation queue shows.
- Sign-in provider details are fetched without a cache.
- A person is not told when posting to their fediverse account fails.
- A reply on the page mentions and threads under the top comment's author, also when it answers
  another reply.
- Text read from the fediverse is rendered as markdown, so `# x` in a reply becomes a heading.
- A blocked person who replies from their fediverse account comes in as a separate remote person.
- Failed registrations at unknown servers use up the hourly allowance for new servers.
- A typed `mastodon.social/@me` is refused as a server name.

## What lived outside the repository

The design mock-ups and the fediverse notes were Claude artifacts in the account the rebuild was
done in and cannot be opened from another account. The mock-ups are built, so nothing is lost with them. The
notes are copied to `docs/fediverse-notes.md` as they stood on 25 December 2026.

## Setting up the new project

1. In the new Claude account, connect GitHub and give Claude access to `fiddur/oratorium`.
   `fiddur/byggvir` and `fiddur/aurboda` are useful to attach when the work touches them.
2. Create a project and paste the instructions below into it.
3. Start a session on the repository and open with something like the first message below. A new
   session starts on the default branch `main`, which is the first release and has neither these
   files nor ratings or the fediverse step: the work is on `develop`.

Project instructions to paste:

> Oratorium is my self-hosted comment server (`fiddur/oratorium`). Check out the `develop` branch
> (the default branch `main` is the last release and lacks `docs/handover.md`) and read `docs/handover.md`, `CLAUDE.md` and
> `README.md` before doing anything. Work goes to `develop` as pull requests;
> nothing goes to `main` unless I say so. Have every pull request reviewed by a fresh, sceptical
> reviewer agent that runs the code, and merge on its approval once CI is green. Be concise, and
> do not ask for permission for work inside the cloud session.

A first message:

> Check out `develop`, read `docs/handover.md` and tell me in a few lines where Oratorium stands
> and what you would do next. Then check whether `develop` and `main` have moved since the handover was written.
