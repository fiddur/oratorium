import type { PushLanguage } from '@oratorium/shared'

import { html } from './html.ts'
import { shell } from './pages.ts'

export const MANIFEST = {
  name: 'Oratorium',
  short_name: 'Oratorium',
  id: '/admin/notifications',
  start_url: '/admin/notifications',
  scope: '/',
  display: 'standalone',
  background_color: '#f5f5f2',
  theme_color: '#1f6f5c',
  icons: [192, 512].map((size) => ({
    src: `/admin/assets/icon-${size}.png`,
    sizes: `${size}x${size}`,
    type: 'image/png',
  })),
}

export const WORKER_SCRIPT = `self.addEventListener('install', function () { self.skipWaiting() })
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()) })
self.addEventListener('push', function (event) {
  var told = event.data ? event.data.json() : {}
  event.waitUntil(self.registration.showNotification(told.title || 'Oratorium', {
    body: told.body || '',
    tag: told.tag,
    renotify: Boolean(told.tag),
    icon: '/admin/assets/icon-192.png',
    data: { url: told.url }
  }))
})
self.addEventListener('notificationclick', function (event) {
  event.notification.close()
  var url = event.notification.data && event.notification.data.url
  if (url) event.waitUntil(self.clients.openWindow(url))
})
`

export const PUSH_SCRIPT = `(function () {
  var root = document.getElementById('push')
  var button = document.getElementById('allow')
  var able = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  var apple = /iPhone|iPad/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

  function show(name) {
    root.querySelectorAll('[data-when]').forEach(function (part) {
      part.hidden = part.dataset.when !== name
    })
  }

  function subscribe(manager) {
    return manager.subscribe({ userVisibleOnly: true, applicationServerKey: root.dataset.key })
  }

  function subscription(registration) {
    var manager = registration.pushManager
    return subscribe(manager).catch(function () {
      return manager.getSubscription().then(function (old) {
        if (!old) throw new Error('refused')
        return old.unsubscribe().then(function () { return subscribe(manager) })
      })
    })
  }

  function save(made) {
    var given = made.toJSON()
    return fetch('/api/push/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: root.dataset.ticket, endpoint: given.endpoint, keys: given.keys })
    }).then(function (answered) {
      if (answered.status === 410) return show('expired')
      if (!answered.ok) throw new Error('not saved')
      show('done')
      if (window.opener) setTimeout(function () { window.close() }, 1500)
    })
  }

  if (!able) return show(apple ? 'apple' : 'unable')
  if (Notification.permission === 'denied') return show('denied')
  show('ask')

  button.addEventListener('click', function () {
    button.disabled = true
    Notification.requestPermission()
      .then(function (answer) {
        if (answer === 'denied') return show('denied')
        if (answer !== 'granted') return
        return navigator.serviceWorker.register('/push-worker.js')
          .then(function () { return navigator.serviceWorker.ready })
          .then(subscription)
          .then(save)
      })
      .catch(function () { show('failed') })
      .then(function () { button.disabled = false })
  })
})()
`

const en = {
  title: 'Get notifications on this device?',
  about: (person: string, where: string | undefined) =>
    `For ${person}, about ${where === undefined ? 'every site here' : where}. Go on only if that is you.`,
  allow: 'Turn on',
  what: 'You are told about replies to you and new comments on pages you follow or have commented on, and, if you look after a site, about every comment there. Signing out turns it off again.',
  done: 'Notifications are on',
  done_more: 'You can close this window.',
  denied: 'Notifications are blocked',
  denied_more:
    'This browser has been told not to show notifications from this address. Allow them in the settings for this site, then load this page again.',
  apple: 'One more step on iPhone and iPad',
  apple_more:
    'Notifications only work there from the Home Screen. Tap Share, choose “Add to Home Screen”, open Oratorium from its new icon, sign in and turn notifications on there. It needs iOS 16.4 or later.',
  unable: 'This browser cannot do it',
  unable_more: 'It does not support push notifications, or has them switched off in a private window.',
  failed: 'That did not work',
  failed_more: 'The browser could not turn notifications on. Load this page again to try once more.',
  expired: 'This page has run out',
  expired_more: 'Close it and start again from where you came.',
  manage: 'Choose what you are told about',
  loading: 'This page needs JavaScript.',
}

const sv: typeof en = {
  title: 'Få aviseringar på den här enheten?',
  about: (person, where) =>
    `För ${person}, om ${where === undefined ? 'alla sajter här' : where}. Gå bara vidare om det är du.`,
  allow: 'Slå på',
  what: 'Du får veta när någon svarar dig och när det kommer nya kommentarer på sidor du följer eller har kommenterat, och om du sköter en sajt, om varje kommentar där. Loggar du ut stängs det av igen.',
  done: 'Aviseringar är på',
  done_more: 'Du kan stänga fönstret.',
  denied: 'Aviseringar är blockerade',
  denied_more:
    'Webbläsaren har fått veta att den inte ska visa aviseringar från den här adressen. Tillåt dem i inställningarna för webbplatsen och ladda om sidan.',
  apple: 'Ett steg till på iPhone och iPad',
  apple_more:
    'Där fungerar aviseringar bara från hemskärmen. Tryck på Dela, välj ”Lägg till på hemskärmen”, öppna Oratorium från den nya ikonen, logga in och slå på aviseringar där. Det kräver iOS 16.4 eller senare.',
  unable: 'Den här webbläsaren klarar det inte',
  unable_more: 'Den saknar stöd för push-aviseringar, eller har dem avstängda i ett privat fönster.',
  failed: 'Det fungerade inte',
  failed_more: 'Webbläsaren kunde inte slå på aviseringar. Ladda om sidan för att försöka igen.',
  expired: 'Sidan har gått ut',
  expired_more: 'Stäng den och börja om där du kom ifrån.',
  manage: 'Välj vad du vill få veta',
  loading: 'Sidan kräver JavaScript.',
}

const TEXTS: Record<PushLanguage, typeof en> = { en, sv }

export interface PushView {
  ticket: string
  key: string
  person: string
  site_name: string | undefined
  language: PushLanguage
}

export const pushPage = ({ ticket, key, person, site_name, language }: PushView): string => {
  const t = TEXTS[language]
  const outcomes = [
    ['done', t.done, t.done_more],
    ['denied', t.denied, t.denied_more],
    ['apple', t.apple, t.apple_more],
    ['unable', t.unable, t.unable_more],
    ['failed', t.failed, t.failed_more],
    ['expired', t.expired, t.expired_more],
  ] as const

  return shell(
    t.title,
    html`<div id="push" role="status" data-ticket="${ticket}" data-key="${key}">
        <noscript><p>${t.loading}</p></noscript>
        <div class="list" data-when="ask" hidden>
          <h1>${t.title}</h1>
          <p>${t.about(person, site_name)}</p>
          <button class="idp" id="allow" type="button">${t.allow}</button>
          <p class="quiet">${t.what}</p>
        </div>
        ${outcomes.map(
          ([name, heading, more]) =>
            html`<div data-when="${name}" hidden>
              <h1>${heading}</h1>
              <p class="quiet">${more}</p>
            </div>`,
        )}
      </div>
      <p class="foot"><a href="/admin/notifications">${t.manage}</a></p>`,
    { script: '/push.js', manifest: true, language },
  )
}

export const pushGonePage = (): string =>
  shell(
    en.expired,
    html`<div>
      <h1>${en.expired}</h1>
      <p class="quiet">${en.expired_more}</p>
    </div>`,
  )
