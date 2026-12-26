import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { z } from 'zod'

const messageSchema = z.object({ title: z.string(), body: z.string(), url: z.string(), tag: z.string() })

export interface Pushed extends z.infer<typeof messageSchema> {
  endpoint: string
  authorization: string
}

export const pretendBrowser = (endpoint: string) => {
  const pair = createECDH('prime256v1')
  const own = pair.generateKeys()
  const auth = randomBytes(16)

  const read = (body: Uint8Array) => {
    const bytes = Buffer.from(body)
    const salt = bytes.subarray(0, 16)
    const length = bytes[20] ?? 0
    const theirs = bytes.subarray(21, 21 + length)
    const sealed = bytes.subarray(21 + length)
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), own, theirs])
    const secret = Buffer.from(hkdfSync('sha256', pair.computeSecret(theirs), auth, info, 32))
    const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16))
    const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12))
    const opening = createDecipheriv('aes-128-gcm', key, nonce)
    opening.setAuthTag(sealed.subarray(-16))
    const plain = Buffer.concat([opening.update(sealed.subarray(0, -16)), opening.final()])

    return messageSchema.parse(JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()))
  }

  return {
    endpoint,
    keys: { p256dh: own.toString('base64url'), auth: auth.toString('base64url') },
    read,
  }
}

export type PretendBrowser = ReturnType<typeof pretendBrowser>

export const pretendPushService = () => {
  const browsers = new Map<string, PretendBrowser>()
  const answers = new Map<string, number[]>()
  const pushed: Pushed[] = []
  const asked: string[] = []

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const endpoint = new Request(input).url
    const browser = browsers.get(endpoint)
    asked.push(endpoint)
    const status = answers.get(endpoint)?.shift() ?? 201
    if (browser !== undefined && status === 201 && init?.body instanceof Uint8Array) {
      const authorization = new Headers(init.headers).get('authorization') ?? ''
      pushed.push({ endpoint, authorization, ...browser.read(init.body) })
    }

    return Promise.resolve(new Response(null, { status }))
  }

  const browser = (name: string): PretendBrowser => {
    const endpoint = `https://push.example.net/${name}`
    const made = browsers.get(endpoint) ?? pretendBrowser(endpoint)
    browsers.set(made.endpoint, made)

    return made
  }

  return { fetch, browser, pushed, asked, answers }
}
