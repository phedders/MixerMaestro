import dgram from 'node:dgram'
import os from 'node:os'
import { decodePacket, encodeMessage } from '../../shared/osc.ts'
import type { DiscoveredConsole, ScanResult } from '../../shared/types.ts'
import { parseIdentity } from './identity.ts'

const OSC_PORT = 10023
const SCAN_TIMEOUT_MS = 2400

export interface ScanTarget {
  address: string
  label: string
}

export interface ScanOptions {
  targets?: ScanTarget[]
  port?: number
  timeoutMs?: number
}

export interface LocalNetwork {
  address: string
  netmask: string
  broadcast: string
  cidr: string
}

export function ipv4ToInt(address: string): number | null {
  const parts = address.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return null
  }
  return (
    ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
  )
}

function intToIpv4(value: number): string {
  return [24, 16, 8, 0]
    .map((shift) => (value >>> shift) & 255)
    .join('.')
}

export function broadcastAddress(
  address: string,
  netmask: string,
): string | null {
  const ip = ipv4ToInt(address)
  const mask = ipv4ToInt(netmask)
  if (ip === null || mask === null) return null
  return intToIpv4((ip & mask) | (~mask >>> 0))
}

export function cidrNotation(address: string, netmask: string): string | null {
  const ip = ipv4ToInt(address)
  const mask = ipv4ToInt(netmask)
  if (ip === null || mask === null) return null
  const prefix = mask
    .toString(2)
    .split('')
    .filter((bit) => bit === '1').length
  return `${intToIpv4(ip & mask)}/${prefix}`
}

/** Every non-loopback IPv4 interface on this host. */
export function localNetworks(): LocalNetwork[] {
  const networks: LocalNetwork[] = []
  const seen = new Set<string>()

  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue
      if (entry.family !== 'IPv4') continue

      const broadcast = broadcastAddress(entry.address, entry.netmask)
      const cidr = cidrNotation(entry.address, entry.netmask)
      if (!broadcast || !cidr) continue

      const key = `${broadcast}/${cidr}`
      if (seen.has(key)) continue
      seen.add(key)

      networks.push({
        address: entry.address,
        netmask: entry.netmask,
        broadcast,
        cidr,
      })
    }
  }

  return networks
}

/**
 * Send `/xinfo` to every interface broadcast address (and the limited global
 * broadcast) and collect consoles that answer on UDP 10023.
 */
export async function scanConsoles(
  options: ScanOptions = {},
): Promise<ScanResult> {
  const port = options.port ?? OSC_PORT
  const timeoutMs = options.timeoutMs ?? SCAN_TIMEOUT_MS
  const discoveredTargets = options.targets === undefined

  const networks = discoveredTargets
    ? localNetworks().map((network) => ({
        address: network.broadcast,
        label: network.cidr,
      }))
    : (options.targets ?? [])

  const targets = [...networks]
  if (discoveredTargets || targets.length === 0) {
    targets.push({ address: '255.255.255.255', label: 'broadcast' })
  }

  const socket = dgram.createSocket('udp4')
  const consoles = new Map<string, DiscoveredConsole>()

  socket.on('message', (data, remote) => {
    try {
      for (const message of decodePacket(new Uint8Array(data))) {
        if (message.address !== '/xinfo') continue
        const identity = parseIdentity(message.args)
        consoles.set(`${remote.address}|${identity.name}`, {
          host: remote.address,
          name: identity.name,
          model: identity.model,
          firmware: identity.firmware,
        })
      }
    } catch {
      // Ignore malformed datagrams from unrelated devices.
    }
  })

  await new Promise<void>((resolve) => {
    socket.bind(0, () => resolve())
    socket.once('error', () => resolve())
  })

  try {
    socket.setBroadcast(true)
  } catch {
    // Some environments do not allow broadcast; unicast targets still work.
  }

  const packet = encodeMessage({ address: '/xinfo', args: [] })
  const send = () => {
    for (const target of targets) {
      try {
        socket.send(packet, port, target.address)
      } catch {
        // A network may be down; keep scanning the rest.
      }
    }
  }

  send()
  const repeat = setInterval(send, 450)

  await new Promise((resolve) => setTimeout(resolve, timeoutMs))
  clearInterval(repeat)

  try {
    socket.close()
  } catch {
    // Already closed.
  }

  return {
    consoles: [...consoles.values()].sort((a, b) =>
      `${a.name}${a.host}`.localeCompare(`${b.name}${b.host}`),
    ),
    networks: [...new Set(networks.map((network) => network.label))],
  }
}
