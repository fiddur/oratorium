import type { PublicProvider, PushLanguage } from '@oratorium/shared'

import type { Html } from './html.ts'

import { html, raw } from './html.ts'

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f2;--surface:#fff;--ink:#1b1d1c;--quiet:#5f6763;--line:#c9cdc6;--accent:#1f6f5c}
@media (prefers-color-scheme:dark){:root{--bg:#161817;--surface:#1f2221;--ink:#eceeeb;--quiet:#a4aca7;--line:#3a3f3c;--accent:#7fd1bb}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:460px;min-height:100vh;margin:0 auto;padding:28px 36px 32px;display:flex;flex-direction:column;gap:28px}
.brand{font-weight:600;letter-spacing:.01em;color:var(--quiet)}
h1{margin:0 0 6px;font-size:1.75rem;line-height:1.15;font-weight:600;text-wrap:balance}
p{margin:0}
.quiet{color:var(--quiet)}
.small{font-size:.875rem;display:flex;flex-direction:column;gap:8px}
.list{display:flex;flex-direction:column;gap:10px}
.idp{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:10px;min-height:52px;padding:0 16px;font:inherit;font-weight:600;display:flex;align-items:center;gap:12px;cursor:pointer;text-decoration:none;width:100%}
.idp:hover,.idp:focus-visible{border-color:var(--accent);outline:2px solid var(--accent);outline-offset:1px}
.ic{width:28px;height:28px;border-radius:50%;background:var(--ink);color:var(--bg);display:inline-flex;align-items:center;justify-content:center;font-size:.875rem;font-weight:700;flex:none}
label{display:flex;flex-direction:column;gap:6px;font-weight:600}
input{font:inherit;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--ink)}
.foot{margin-top:auto;font-size:.8125rem;color:var(--quiet)}
.foot a,.document a{color:var(--accent)}
.document{max-width:720px}
.document section{display:flex;flex-direction:column;gap:10px}
.document h2{margin:0;font-size:1.1875rem;line-height:1.3}
.document ul{margin:0;padding-left:1.25em;display:flex;flex-direction:column;gap:6px}
`

const APP_LINKS =
  '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/admin/assets/icon-192.png">'

interface Extras {
  script?: '/auth/done.js' | '/push.js'
  onward?: string
  manifest?: boolean
  document?: boolean
  language?: PushLanguage
}

export const shell = (
  title: string,
  body: Html,
  { script, onward, manifest = false, document = false, language = 'en' }: Extras = {},
): string =>
  html`<!doctype html>
    <html lang="${language}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        ${document ? '' : raw('<meta name="robots" content="noindex" />')}
        ${onward === undefined ? '' : html`<meta http-equiv="refresh" content="0;url=${onward}" />`}
        ${manifest ? raw(APP_LINKS) : ''}
        <title>${title}</title>
        <style>
          ${raw(STYLE)}
        </style>
      </head>
      <body>
        <main${document ? raw(' class="document"') : ''}>
          <div class="brand">Oratorium</div>
          ${body}
        </main>
        ${script === undefined ? '' : html`<script src="${script}"></script>`}
      </body>
    </html>`.html

export interface LoginView {
  state: string
  site_name: string | undefined
  host: string
  providers: PublicProvider[]
}

export const loginPage = ({ state, site_name, host, providers }: LoginView): string =>
  shell(
    'Sign in',
    html`<div>
        <h1>${site_name === undefined ? 'Sign in to Oratorium' : 'Sign in to comment'}</h1>
        <p class="quiet">
          ${site_name === undefined ? '' : html`on <strong>${site_name}</strong> · `}${host}
        </p>
      </div>
      ${
        providers.length === 0
          ? html`<p>No sign-in provider is switched on yet.</p>`
          : html`<div class="list">
              ${providers.map(
                (provider) =>
                  html`<a class="idp" href="/auth/start/${provider.id}?state=${state}"
                    ><span class="ic" aria-hidden="true">${provider.label.slice(0, 1)}</span>Continue with
                    ${provider.label}</a
                  >`,
              )}
            </div>`
      }
      <div class="small quiet">
        <p>
          Your name and picture are shown next to your comments. You can change the name after signing in.
        </p>
        <p>Your email address is only shown to the person who runs this comment server.</p>
      </div>
      <p class="foot">
        This window closes by itself when you are signed in. By signing in you agree to the
        <a href="/terms" target="_blank">terms of use</a>. See also the
        <a href="/privacy" target="_blank">privacy policy</a>.
      </p>`,
  )

export interface DoneView {
  state: string
  code: string
  origin: string
  return_url: string | null
}

export const donePage = ({ state, code, origin, return_url }: DoneView): string =>
  shell(
    'Signed in',
    html`<div
      id="handover"
      data-pass="${state}.${code}"
      data-origin="${origin}"
      data-return="${return_url ?? ''}"
    >
      <h1>You are signed in</h1>
      <p class="quiet">This window closes by itself. If it stays open, close it and go back to the page.</p>
    </div>`,
    { script: '/auth/done.js' },
  )

export const failedPage = (reason: string): string =>
  shell(
    'Sign-in did not work',
    html`<div>
        <h1>Sign-in did not work</h1>
        <p class="quiet">${reason}</p>
      </div>
      <p>Close this window and try again from the page.</p>`,
  )

export interface ConfirmView {
  state: string
  nonce: string
  account: string
  person: string
  host: string
}

export const confirmPage = ({ state, nonce, account, person, host }: ConfirmView): string =>
  shell(
    'Connect this account?',
    html`<div>
        <h1>Connect ${account}?</h1>
        <p class="quiet">
          Someone signed in on <strong>${host}</strong> under the name “<strong>${person}</strong>” asked for
          this. That name is one they chose themselves. Go on only if that is you.
        </p>
      </div>
      <form class="list" method="post" action="/auth/connect">
        <input type="hidden" name="state" value="${state}" />
        <input type="hidden" name="nonce" value="${nonce}" />
        <button class="idp" type="submit" name="choice" value="yes">Connect</button>
        <button class="idp" type="submit" name="choice" value="no">Cancel</button>
      </form>
      <div class="small quiet">
        <p>
          Connecting lets that person sign in here with ${account}, and post from it when they write a
          comment. If someone sent you a link that led to this page, choose Cancel.
        </p>
      </div>`,
  )

export const devPage = (state: string): string =>
  shell(
    'Test sign-in',
    html`<div>
        <h1>Test sign-in</h1>
        <p class="quiet">Only offered while DEV_LOGIN=1. Anyone can be anyone.</p>
      </div>
      <form class="list" method="post" action="/auth/dev">
        <input type="hidden" name="state" value="${state}" />
        <label>Name <input name="name" required maxlength="60" autofocus /></label>
        <button class="idp" type="submit">Continue</button>
      </form>`,
  )

export interface ServerView {
  state: string
  provider: PublicProvider
  problem: string | undefined
}

export const serverPage = ({ state, provider, problem }: ServerView): string =>
  shell(
    `Sign in with ${provider.label}`,
    html`<div>
        <h1>Where is your account?</h1>
        <p class="quiet">
          ${provider.label} accounts live on many servers. Type yours, or your whole handle.
        </p>
      </div>
      <form class="list" method="post" action="/auth/start/${provider.id}">
        <input type="hidden" name="state" value="${state}" />
        <label
          >Your server or handle
          <input
            name="server"
            required
            maxlength="300"
            autofocus
            autocapitalize="none"
            autocomplete="off"
            spellcheck="false"
            placeholder="mastodon.social or @you@mastodon.social"
        /></label>
        ${problem === undefined ? '' : html`<p role="alert">${problem}</p>`}
        <button class="idp" type="submit">Continue</button>
      </form>
      <div class="small quiet">
        <p>
          You sign in on your own server and it asks whether Oratorium may read your profile and post for you.
          Nothing is posted unless you leave the box ticked when you write a comment.
        </p>
      </div>`,
  )

export const onwardPage = (host: string, target: string): string =>
  shell(
    'Signing in',
    html`<div>
        <h1>Taking you to ${host}</h1>
        <p class="quiet">If nothing happens, use the link.</p>
      </div>
      <p><a class="idp" href="${target}">Continue on ${host}</a></p>`,
    { onward: target },
  )

export const demoPage = (siteId: string): string =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Oratorium demo page</title>
        <style>
          body {
            margin: 0 auto;
            max-width: 720px;
            padding: 32px 20px 80px;
            font:
              17px/1.6 Georgia,
              serif;
            color: #26221b;
            background: #f7f3ea;
          }
          a {
            color: #9a5b13;
          }
          @media (prefers-color-scheme: dark) {
            body {
              color: #ece6d8;
              background: #1b1814;
            }
            a {
              color: #e0a964;
            }
          }
        </style>
      </head>
      <body>
        <h1>A page with comments</h1>
        <p>This page only exists while DEV_LOGIN=1. It shows the comment section as a host page would.</p>
        <div id="oratorium"></div>
        <script async src="/embed.js" data-site="${siteId}" data-page="demo"></script>
      </body>
    </html>`.html
