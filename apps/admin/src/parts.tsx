import type { CommentStatus } from '@oratorium/shared'
import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import { sentenceOf } from './api.ts'
import { exactOf, whenOf } from './text.ts'

const TINTS = 4

const tintOf = (id: string): number =>
  id.split('').reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % TINTS

export interface AvatarProps {
  id: string
  name: string
  avatar_url: string | null
  blocked?: boolean
  big?: boolean
}

export const Avatar = ({ id, name, avatar_url, blocked = false, big = false }: AvatarProps) => {
  const size = big ? 44 : 30

  return avatar_url === null ? (
    <span
      class={`avatar ${big ? 'big' : ''} ${blocked ? 'tint-off' : `tint-${tintOf(id)}`}`}
      aria-hidden="true"
    >
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <img class={`avatar ${big ? 'big' : ''}`} src={avatar_url} alt="" width={size} height={size} />
  )
}

const STATUS = {
  pending: { label: 'Waiting', look: 'wait' },
  visible: { label: 'Published', look: 'line' },
  hidden: { label: 'Hidden', look: 'mute' },
} as const

export const StatusChip = ({ status }: { status: CommentStatus }) => (
  <span class={`chip ${STATUS[status].look}`}>{STATUS[status].label}</span>
)

export const When = ({ at }: { at: string }) => (
  <time dateTime={at} title={exactOf(at)}>
    {whenOf(at)}
  </time>
)

export const Problem = ({ failure, special }: { failure: unknown; special?: Record<string, string> }) =>
  failure === undefined ? null : (
    <p class="problem" role="alert">
      {typeof failure === 'string' ? failure : sentenceOf(failure, special)}
    </p>
  )

export const Lone = ({ children, wide = false }: { children: ComponentChildren; wide?: boolean }) => (
  <main class={wide ? 'lone wide' : 'lone'}>
    <div class="brand quiet">Oratorium</div>
    {children}
  </main>
)

export const Said = ({ children }: { children?: ComponentChildren }) => (
  <p class="said" role="status">
    {children}
  </p>
)

export interface SegmentsProps<Value extends string> {
  label: string
  options: readonly { value: Value; label: string }[]
  value: Value
  pick: (value: Value) => void
  tight?: boolean
}

export const Segments = <Value extends string>({
  label,
  options,
  value,
  pick,
  tight = false,
}: SegmentsProps<Value>) => (
  <div role="group" aria-label={label} class={`segments ${tight ? 'tight' : ''}`}>
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        class="segment"
        aria-pressed={option.value === value}
        onClick={() => pick(option.value)}
      >
        {option.label}
      </button>
    ))}
  </div>
)

export const CopyButton = ({ text }: { text: string }) => {
  const [said, setSaid] = useState('Copy')

  const copy = async () => {
    const done =
      'clipboard' in navigator &&
      (await navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      ))

    setSaid(done ? 'Copied' : 'Could not copy')
    setTimeout(() => setSaid('Copy'), 2000)
  }

  return (
    <button type="button" class="button small" onClick={() => void copy()}>
      <span aria-live="polite">{said}</span>
    </button>
  )
}

const Icon = ({ d, width = 2 }: { d: string; width?: number }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={width}
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
)

export const CheckIcon = () => <Icon d="M5 12l5 5 9-10" width={2.2} />

export const HideIcon = () => (
  <Icon d="M3 3l18 18M10.6 6.2A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-3 3.4M6.5 7.7A15 15 0 0 0 3 12s4 6 9 6a9 9 0 0 0 3-.5" />
)

export const ShowIcon = () => <Icon d="M4 9h10a5 5 0 0 1 0 10H8M4 9l4-4M4 9l4 4" />

export const CrossIcon = () => <Icon d="M6 6l12 12M18 6 6 18" width={2.5} />

export const UpIcon = () => <Icon d="M12 19V5M6 11l6-6 6 6" />

export const DownIcon = () => <Icon d="M12 5v14M6 13l6 6 6-6" />
