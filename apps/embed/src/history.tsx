import type { Comment, Version, VersionInfo } from '@oratorium/shared'

import { useEffect, useRef, useState } from 'preact/hooks'

import { useShared } from './context.ts'
import { Stars } from './parts.tsx'
import { fullTime } from './time.ts'

export const History = ({ comment, onClose }: { comment: Comment; onClose: () => void }) => {
  const { api, t, lang } = useShared()
  const [versions, setVersions] = useState<VersionInfo[]>([])
  const [chosen, setChosen] = useState(0)
  const [loaded, setLoaded] = useState<Record<string, Version>>({})
  const [changes, setChanges] = useState(true)
  const dialog = useRef<HTMLDialogElement>(null)
  const wanted = versions[chosen]?.id

  useEffect(() => {
    dialog.current?.showModal()
    void api.call<VersionInfo[]>(`/api/comments/${comment.id}/versions`).then((answered) => {
      if ('error' in answered) return
      setVersions(answered.data)
      setChosen(answered.data.length - 1)
    })
  }, [api, comment.id])

  useEffect(() => {
    if (wanted === undefined) return

    void api.call<Version>(`/api/comments/${comment.id}/versions/${wanted}`).then((answered) => {
      if ('data' in answered) setLoaded((known) => ({ ...known, [wanted]: answered.data }))
    })
  }, [api, comment.id, wanted])

  const labelOf = (index: number): string =>
    index === versions.length - 1 ? t.current : index === 0 ? t.original : t.version(index + 1)
  const shown = wanted === undefined ? undefined : loaded[wanted]

  return (
    <dialog
      ref={dialog}
      aria-labelledby="history-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current?.close()
      }}
    >
      <div class="sheet">
        <div>
          <h3 id="history-title">{t.history}</h3>
          <p class="quiet">{t.history_sub(comment.author?.name ?? '', Math.max(versions.length - 1, 1))}</p>
        </div>
        <div class="versions">
          <ol reversed>
            {versions
              .map((version, index) => (
                <li key={version.id}>
                  <button type="button" aria-current={index === chosen} onClick={() => setChosen(index)}>
                    <strong>{labelOf(index)}</strong>
                    {version.rating !== null && (
                      <Stars rating={version.rating} label={t.rated(version.rating)} />
                    )}
                    <span class="quiet">{fullTime(version.created_at, lang)}</span>
                  </button>
                </li>
              ))
              .toReversed()}
          </ol>
          <div class="shown">
            {shown !== undefined && chosen > 0 && (
              <label class="quiet">
                <input
                  type="checkbox"
                  checked={changes}
                  onChange={(event) => setChanges(event.currentTarget.checked)}
                />{' '}
                {t.show_changes}
              </label>
            )}
            {shown === undefined ? (
              <p class="quiet">…</p>
            ) : changes && chosen > 0 ? (
              <p class="diff">
                {shown.diff.map((part, index) =>
                  part.op === 'added' ? (
                    <ins key={index}>{part.text}</ins>
                  ) : part.op === 'removed' ? (
                    <del key={index}>{part.text}</del>
                  ) : (
                    part.text
                  ),
                )}
              </p>
            ) : (
              <div class="body" dangerouslySetInnerHTML={{ __html: shown.html }} />
            )}
            {changes && chosen > 0 && <p class="quiet small">{t.changes_note}</p>}
          </div>
        </div>
        <div class="foot">
          <span class="quiet small">{t.public_note}</span>
          <button class="go" type="button" onClick={() => dialog.current?.close()}>
            {t.close}
          </button>
        </div>
      </div>
    </dialog>
  )
}
