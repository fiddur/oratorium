import { useEffect, useRef, useState } from 'preact/hooks'

export interface Loaded<Data> {
  data: Data | undefined
  failure: unknown
  loading: boolean
  reload: () => Promise<void>
}

export const useLoad = <Data>(load: () => Promise<Data>, keys: unknown[]): Loaded<Data> => {
  const [data, setData] = useState<Data>()
  const [failure, setFailure] = useState<unknown>()
  const [loading, setLoading] = useState(true)
  const latest = useRef(0)

  const reload = async () => {
    latest.current += 1
    const turn = latest.current
    setLoading(true)

    try {
      const answered = await load()
      if (turn === latest.current) {
        setData(answered)
        setFailure(undefined)
      }
    } catch (caught) {
      if (turn === latest.current) setFailure(caught)
    }

    if (turn === latest.current) setLoading(false)
  }

  useEffect(() => {
    void reload()
  }, keys)

  return { data, failure, loading, reload }
}

export const useTitle = (title: string): void => {
  useEffect(() => {
    document.title = `${title} · Oratorium`
  }, [title])
}

export const useLater = <Value>(value: Value, ms: number): Value => {
  const [settled, setSettled] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)

    return () => clearTimeout(timer)
  }, [value, ms])

  return settled
}
