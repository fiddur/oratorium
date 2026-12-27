import type { AddressInfo } from 'node:net'

import { once } from 'node:events'
import { createServer } from 'node:net'

export const smtpServer = async ({ password }: { password?: string } = {}) => {
  const seen: { auth: string[]; from: string[]; to: string[]; messages: string[] } = {
    auth: [],
    from: [],
    to: [],
    messages: [],
  }

  const answerTo = (line: string): string => {
    if (/^EHLO/i.test(line)) return password === undefined ? '250 test' : '250-test\r\n250 AUTH PLAIN'
    if (/^AUTH PLAIN /i.test(line)) {
      const given = Buffer.from(line.slice('AUTH PLAIN '.length), 'base64').toString().split('\0')
      seen.auth.push(given.slice(1).join(':'))

      return given[2] === password ? '235 ok' : '535 wrong password'
    }
    if (/^STARTTLS/i.test(line)) return '502 not here'
    if (/^MAIL FROM/i.test(line)) seen.from.push(line)
    if (/^RCPT TO/i.test(line)) seen.to.push(line)
    if (/^DATA/i.test(line)) return '354 go on'

    return /^QUIT/i.test(line) ? '221 bye' : '250 ok'
  }

  const server = createServer((socket) => {
    const state = { rest: '', data: false }
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => {
      state.rest += chunk.toString()
      for (;;) {
        const end = state.rest.indexOf(state.data ? '\r\n.\r\n' : '\r\n')
        if (end < 0) return

        const taken = state.rest.slice(0, end)
        state.rest = state.rest.slice(end + (state.data ? 5 : 2))
        if (state.data) {
          seen.messages.push(taken)
          state.data = false
          socket.write('250 taken\r\n')
        } else {
          state.data = /^DATA/i.test(taken)
          socket.write(`${answerTo(taken)}\r\n`)
        }
      }
    })
    socket.write('220 test\r\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const bound = server.address()
  const isInfo = (value: typeof bound): value is AddressInfo => typeof value === 'object' && value !== null

  return {
    seen,
    port: isInfo(bound) ? bound.port : 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
