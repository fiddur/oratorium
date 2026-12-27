# Oratorium conventions

- TypeScript everywhere, pnpm workspace. The backend runs on Node's type stripping, so no enums, no
  parameter properties, and imports carry the `.ts` extension.
- Functional style: no classes, dependencies passed in as a `deps` object, no type casting, no comments.
- Field names are snake_case from database to API to web.
- Schemas live in `packages/shared/src/schemas.ts` (Zod), response types in `packages/shared/src/index.ts`.
  The embed and admin apps import types only, never Zod at runtime.
- Database queries are synchronous (`.all()`, `.get()`, `.run()`); new migrations come from
  `pnpm --filter oratorium-backend db:generate`.
- Markdown is rendered and cleaned on the server only (`services/markdown.ts`). The embed never turns
  markdown into HTML itself, so the preview cannot differ from the published comment.
- The embed script is loaded on other people's pages: keep it small, keep its styles inside the shadow
  root, and add no dependency beyond Preact.
- Before pushing: `pnpm fix`, `pnpm check`, `pnpm test`, `pnpm build`.
- To try it by hand: `DEV_LOGIN=1 pnpm dev:backend`, then `node tryouts/seed.mjs http://localhost:3000 <setup token>`
  and open `/demo` and `/admin/`. `node tryouts/widget.cjs http://localhost:3000` walks through the widget in a
  browser (needs Playwright); run it when a reader-facing flow changed.
  `tryouts/fediverse.cjs` does the same for signing in and posting with a fediverse account, against
  `tryouts/mastodon.mjs` (see the README).
- The README is the overview. What people who run a server need to know lives in `docs/hosting.md`,
  `embedding.md`, `sign-in.md`, `moderation.md`, `notifications.md` and `fediverse.md`; change those with
  the behaviour they describe.
- `docs/handover.md` says where the work stands and how it is run; `docs/fediverse-notes.md` holds the
  reasoning behind the fediverse step and what may come after it.
