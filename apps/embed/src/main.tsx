import { render } from 'preact'

import { createApi } from './api.ts'
import { App } from './app.tsx'
import { stringsFor } from './strings.ts'
import css from './style.css?inline'
import { localeOf } from './time.ts'

const channels = (colour: string): number[] => (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)

const lightness = (colour: string): number => {
  const [red = 0, green = 0, blue = 0] = channels(colour)

  return (red * 299 + green * 587 + blue * 114) / 255_000
}

const clear = (colour: string): boolean => colour === 'transparent' || /[,/]\s*0\)$/.test(colour)

const backgroundOf = (start: Element): string => {
  for (let node: Element | null = start; node !== null; node = node.parentElement) {
    const colour = getComputedStyle(node).backgroundColor
    if (!clear(colour)) return colour
  }

  return 'rgb(255, 255, 255)'
}

const theme = (target: Element): string => {
  const probe = document.createElement('a')
  probe.href = '#'
  probe.style.display = 'none'
  target.append(probe)
  const link = getComputedStyle(probe).color
  probe.remove()

  const ink = getComputedStyle(target).color

  return `:host{--o-link:${link};--o-on:${lightness(link) > 0.6 ? '#111' : '#fff'};--o-bg:${backgroundOf(target)};--o-fg:${ink}}`
}

const mount = (script: HTMLScriptElement, target: Element): void => {
  const site = script.dataset.site
  if (site === undefined || site === '') {
    console.warn('Oratorium: the script tag needs a data-site attribute.')

    return
  }

  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
  const url = canonical ?? `${location.origin}${location.pathname}`
  const lang = localeOf(script.dataset.lang || document.documentElement.lang || navigator.language)
  const style = document.createElement('style')
  style.textContent = theme(target) + css
  const root = target.attachShadow({ mode: 'open' })
  const holder = document.createElement('div')
  root.append(style, holder)

  render(
    <App
      api={createApi(new URL(script.src).origin)}
      page={{ site, key: script.dataset.page?.trim() || url, url, title: document.title }}
      t={stringsFor(lang)}
      lang={lang}
      root={root}
    />,
    holder,
  )
}

const boot = (script: HTMLScriptElement): void => {
  const selector = script.dataset.target ?? '#oratorium'
  const target = document.querySelector(selector)

  if (target !== null) mount(script, target)
  else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => boot(script))
  } else console.warn(`Oratorium: found no element matching ${selector} to put the comments in.`)
}

const relay = (server: string): void => {
  const pass = /^#oratorium-pass=([\w.-]+)$/.exec(location.hash)?.[1]
  if (pass === undefined) return

  history.replaceState(null, '', location.pathname + location.search)
  try {
    localStorage.setItem(`oratorium:${server}:pass`, pass)
  } catch {
    return
  }
  window.close()
}

const current = document.currentScript
if (current instanceof HTMLScriptElement) {
  relay(new URL(current.src).origin)
  boot(current)
}
