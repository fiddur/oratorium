export type Result<T> = { data: T } | { error: string; status: number }

interface Options {
  method?: string
  json?: unknown
  blob?: Blob
}

export interface Api {
  server: string
  key: string
  token: () => string | null
  setToken: (token: string | null) => void
  call: <T>(path: string, options?: Options) => Promise<Result<T>>
}

export const createApi = (server: string): Api => {
  const key = `oratorium:${server}`

  const token = (): string | null => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }

  const setToken = (value: string | null): void => {
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch {
      return
    }
  }

  const call = async <T>(path: string, { method = 'GET', json, blob }: Options = {}): Promise<Result<T>> => {
    const held = token()
    const headers: Record<string, string> = {}
    if (held !== null) headers.authorization = `Bearer ${held}`
    if (json !== undefined) headers['content-type'] = 'application/json'
    if (blob !== undefined) headers['content-type'] = blob.type || 'application/octet-stream'

    try {
      const answered = await fetch(server + path, {
        method,
        headers,
        body: blob ?? (json === undefined ? undefined : JSON.stringify(json)),
      })
      const parsed = answered.status === 204 ? null : await answered.json().catch(() => null)
      if (answered.ok) return { data: parsed }

      const error = typeof parsed?.error === 'string' ? String(parsed.error) : 'failed'

      return { error, status: answered.status }
    } catch {
      return { error: 'network', status: 0 }
    }
  }

  return { server, key, token, setToken, call }
}
