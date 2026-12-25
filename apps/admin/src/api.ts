const TOKEN_KEY = 'oratorium-admin-token'

export interface ApiError {
  status: number
  error: string
}

export const isApiError = (value: unknown): value is ApiError =>
  typeof value === 'object' && value !== null && 'status' in value && 'error' in value

export const tokenOf = (): string | undefined => localStorage.getItem(TOKEN_KEY) ?? undefined

export const keepToken = (token: string): void => localStorage.setItem(TOKEN_KEY, token)

export const dropToken = (): void => localStorage.removeItem(TOKEN_KEY)

export interface ApiOptions {
  setup_token?: string | undefined
  refused?: (status: number, path: string) => void
}

export interface Api {
  get: <Result>(path: string) => Promise<Result>
  post: <Result>(path: string, body?: unknown) => Promise<Result>
  put: <Result>(path: string, body?: unknown) => Promise<Result>
  remove: <Result>(path: string) => Promise<Result>
}

const parsed = (text: string) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const codeOf = (answered: unknown): string =>
  typeof answered === 'object' &&
  answered !== null &&
  'error' in answered &&
  typeof answered.error === 'string'
    ? answered.error
    : 'failed'

export const headersFor = (body: unknown, setup_token?: string): Record<string, string> => {
  const token = tokenOf()

  return {
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    ...(setup_token === undefined ? {} : { 'x-setup-token': setup_token }),
  }
}

export const makeApi = ({ setup_token, refused }: ApiOptions = {}): Api => {
  const request = async <Result>(method: string, path: string, body?: unknown): Promise<Result> => {
    const response = await fetch(path, {
      method,
      headers: headersFor(body, setup_token),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => undefined)

    if (response === undefined) {
      const failure: ApiError = { status: 0, error: 'network' }
      throw failure
    }

    const answered = parsed(await response.text())
    if (!response.ok) {
      const failure: ApiError = { status: response.status, error: codeOf(answered) }
      refused?.(failure.status, path)
      throw failure
    }

    return answered
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    remove: (path) => request('DELETE', path),
  }
}

const SENTENCES: Record<string, string> = {
  network: 'The server did not answer. Check your connection and try again.',
  sign_in: 'You have been signed out. Sign in again to go on.',
  forbidden: 'You are not allowed to do that.',
  origin: 'This address is not allowed to do that.',
  not_found: 'That could not be found. It may have been removed.',
  missing: 'That could not be found. It may have been removed.',
  invalid: 'Something in the form is not right. Check the fields and try again.',
  taken: 'That ID is already in use. Pick another one.',
  secret: 'Enter the client secret you got from the provider.',
  dev_off: 'Test sign-in only works while the server runs with DEV_LOGIN=1.',
  admin: 'Admins cannot be blocked.',
  last_admin: 'There has to be at least one admin.',
  blocked: 'This account is blocked.',
}

export const sentenceOf = (failure: unknown, special: Record<string, string> = {}): string => {
  if (!isApiError(failure)) return 'Something went wrong on this page. Reload it and try again.'

  return (
    special[failure.error] ??
    SENTENCES[failure.error] ??
    `The server refused that (${failure.error}). Try again in a moment.`
  )
}
