import { lookup } from 'node:dns/promises'
import { BlockList } from 'node:net'

const closed = new BlockList()

for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const) {
  closed.addSubnet(network, prefix, 'ipv4')
}

for (const [network, prefix] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  closed.addSubnet(network, prefix, 'ipv6')
}

export const isPublicHost = async (hostname: string): Promise<boolean> => {
  try {
    const found = await lookup(hostname, { all: true })

    return (
      found.length > 0 &&
      found.every(({ address, family }) => !closed.check(address, family === 6 ? 'ipv6' : 'ipv4'))
    )
  } catch {
    return false
  }
}
