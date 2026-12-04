import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import {
  decodePacket,
  encodeMessage,
  type OscMessage,
} from '../packages/core/osc.ts'
import type { ClientInfo, XRemoteStatus } from '../packages/core/xremote.ts'
import { defaultWledConfig } from '../apps/proxy/server/wled.ts'
import type { WebSocket } from 'ws'
import { Auth } from '../apps/proxy/server/auth.ts'
import { frameAncestorsPolicy } from '../apps/proxy/server/index.ts'
import type { XRemoteConfig } from '../apps/proxy/server/config.ts'
import { XRemoteProxy } from '../apps/proxy/server/proxy.ts'

const USERS = [
  { name: 'admin', role: 'admin' as const, token: 'admin-token-123' },
  { name: 'foh', role: 'operator' as const, token: 'foh-token-456' },
]

function untagged(address: string): Uint8Array {
  const bytes = new TextEncoder().encode(address)
  const packet = new Uint8Array(Math.ceil((bytes.length + 1) / 4) * 4)
  packet.set(bytes)
  return packet
}

function makeConfig(): XRemoteConfig {
  return {
    webHost: '127.0.0.1',
    webPort: 0,
    oscHost: '127.0.0.1',
    oscPort: 0,
    oscListeners: [],
    wled: defaultWledConfig(),
    advertiseHost: '',
    advertiseName: '',
    advertiseModel: '',
    deskHost: '',
    deskPort: 10023,
    deskMode: 'demo',
    defaultRole: 'viewer',
    acl: [],
    users: USERS,
    sessionTtlHours: 1,
    sessionSecret: 'a-sufficiently-long-test-secret',
    clientTtlSeconds: 600,
    maxUdpClients: 16,
    meterBanks: [2, 4, 9],
    meterIntervalMs: 7000,
    xremoteIntervalMs: 1000,
    snapshotOnStart: true,
    refreshIntervalSeconds: 0,
    logLevel: 'error',
  }
}

interface Received {
  message: OscMessage
}

class UdpHarness {
  readonly socket = dgram.createSocket('udp4')
  private queue: OscMessage[] = []
  private waiters: {
    predicate(message: OscMessage): boolean
    resolve(received: Received): void
    reject(error: Error): void
    timer: NodeJS.Timeout
  }[] = []

  async open(): Promise<number> {
    this.socket.on('message', (data) => {
      let messages: OscMessage[]
      try {
        messages = decodePacket(new Uint8Array(data))
      } catch {
        return
      }
      for (const message of messages) {
        const index = this.waiters.findIndex((waiter) =>
          waiter.predicate(message),
        )
        if (index >= 0) {
          const [waiter] = this.waiters.splice(index, 1)
          clearTimeout(waiter.timer)
          waiter.resolve({ message })
        } else {
          this.queue.push(message)
        }
      }
    })

    await new Promise<void>((resolve) => this.socket.bind(0, '127.0.0.1', resolve))
    return (this.socket.address() as { port: number }).port
  }

  send(port: number, message: OscMessage): void {
    this.socket.send(
      encodeMessage(message),
      port,
      '127.0.0.1',
    )
  }

  raw(port: number, packet: Uint8Array): void {
    this.socket.send(packet, port, '127.0.0.1')
  }

  next(
    predicate: (message: OscMessage) => boolean,
    timeoutMs = 2500,
  ): Promise<Received> {
    const index = this.queue.findIndex(predicate)
    if (index >= 0) {
      const [message] = this.queue.splice(index, 1)
      return Promise.resolve({ message })
    }

    return new Promise<Received>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.timer !== timer)
        reject(new Error('timed out waiting for an OSC message'))
      }, timeoutMs)
      this.waiters.push({ predicate, resolve, reject, timer })
    })
  }

  queued(): OscMessage[] {
    const messages = this.queue
    this.queue = []
    return messages
  }

  close(): void {
    for (const waiter of this.waiters) clearTimeout(waiter.timer)
    this.waiters = []
    this.socket.close()
  }
}

async function waitFor(
  condition: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('condition was not met in time')
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test('proxies queries, writes, roles, snapshots and meters', async (t) => {
  const config = makeConfig()
  const auth = new Auth(config.users, config.sessionSecret, 1)
  let status: XRemoteStatus | null = null
  let clients: ClientInfo[] = []

  const proxy = new XRemoteProxy(config, auth, {
    onParam: () => {},
    onMeter: () => {},
    onStatus: (next) => {
      status = next
    },
    onClients: (next) => {
      clients = next
    },
  })

  await proxy.start()
  t.after(() => proxy.stop())

  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  const clientPort = await harness.open()
  t.after(() => harness.close())

  // A viewer can read identity and parameters.
  harness.send(udp.port, { address: '/xinfo', args: [] })
  const info = await harness.next((message) => message.address === '/xinfo')
  assert.equal(info.message.args[0], '127.0.0.1')
  assert.equal(info.message.args[2], 'X32')

  harness.send(udp.port, { address: '/ch/01/mix/fader', args: [] })
  const fader = await harness.next(
    (message) => message.address === '/ch/01/mix/fader',
  )
  assert.equal(fader.message.types, 'f')
  assert.equal(typeof fader.message.args[0], 'number')

  // A viewer cannot write.
  harness.send(udp.port, {
    address: '/ch/01/mix/fader',
    args: [0.42],
    types: 'f',
  })
  const denied = await harness.next((message) =>
    message.address === '/mixer-maestro/error',
  )
  assert.match(String(denied.message.args[0]), /cannot change the mix/)

  // Logging in with the admin token elevates this UDP endpoint.
  harness.send(udp.port, {
    address: '/mixer-maestro/login',
    args: ['admin-token-123'],
    types: 's',
  })
  const role = await harness.next(
    (message) => message.address === '/mixer-maestro/role',
  )
  assert.equal(role.message.args[0], 'admin')

  harness.send(udp.port, {
    address: '/ch/01/mix/fader',
    args: [0.42],
    types: 'f',
  })
  await new Promise((resolve) => setTimeout(resolve, 80))

  harness.send(udp.port, { address: '/ch/01/mix/fader', args: [] })
  const changed = await harness.next(
    (message) =>
      message.address === '/ch/01/mix/fader' &&
      Math.abs(Number(message.args[0]) - 0.42) < 1e-6,
  )
  assert.ok(changed)

  // Subscribing replays the cached parameters.
  harness.send(udp.port, { address: '/xremote', args: [] })
  const name = await harness.next(
    (message) => message.address === '/ch/01/config/name',
    3500,
  )
  assert.equal(name.message.args[0], 'Kick')

  // And meter subscriptions start the matching stream.
  harness.send(udp.port, {
    address: '/meters',
    args: ['/meters/4'],
    types: 's',
  })
  const meter = await harness.next(
    (message) => message.address === '/meters/4',
    2500,
  )
  assert.ok(meter.message.args[0] instanceof Uint8Array)

  // An admin can pin this endpoint to view-only, overriding the token.
  const id = `127.0.0.1:${clientPort}`
  await waitFor(() => clients.some((client) => client.id === id))
  const pinned = proxy.setClientRole(id, 'viewer')
  assert.equal(pinned.role, 'viewer')

  harness.send(udp.port, {
    address: '/ch/01/mix/on',
    args: [0],
    types: 'i',
  })
  const deniedAgain = await harness.next((message) =>
    message.address === '/mixer-maestro/error',
  )
  assert.match(String(deniedAgain.message.args[0]), /cannot change the mix/)

  // Clearing the override restores the token role.
  const restored = proxy.setClientRole(id, null)
  assert.equal(restored.role, 'admin')

  assert.equal(proxy.policyInfo().users.length, 2)
  assert.equal(proxy.storeEntries('/ch/01').length > 0, true)
})

test('supports polling and batch subscriptions from third-party X32 clients', async (t) => {
  const config = makeConfig()
  config.acl = [
    { cidr: '127.0.0.1/32', role: 'operator', label: 'third-party controller' },
  ]

  let status: XRemoteStatus | null = null
  let clients: ClientInfo[] = []
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: (next) => {
        clients = next
      },
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  const clientPort = await harness.open()
  t.after(() => harness.close())
  const clientId = `127.0.0.1:${clientPort}`

  // Discovery and identity work exactly like a console on the LAN. Some
  // clients send these commands without an OSC type tag; the X32 accepts that.
  harness.raw(udp.port, untagged('/xinfo'))
  const info = await harness.next((message) => message.address === '/xinfo')
  assert.equal(info.message.args[0], '127.0.0.1')
  assert.equal(info.message.args[2], 'X32')

  harness.send(udp.port, { address: '/status', args: [] })
  const statusReply = await harness.next(
    (message) => message.address === '/status',
  )
  assert.equal(statusReply.message.args[1], '127.0.0.1')
  assert.equal(statusReply.message.args[2], 'XREMOTE DEMO (Proxy)')

  // Mixing Station style event subscription.
  harness.raw(udp.port, untagged('/xremote'))
  const cached = await harness.next(
    (message) => message.address === '/ch/01/config/name',
  )
  assert.equal(cached.message.args[0], 'Kick')

  // X32-Mix style polling subscription; the meter path must start a stream.
  harness.send(udp.port, {
    address: '/formatsubscribe',
    args: ['/meters/15'],
    types: 's',
  })
  const rta = await harness.next(
    (message) => message.address === '/meters/15',
    3000,
  )
  assert.ok(rta.message.args[0] instanceof Uint8Array)

  // /batchsubscribe carries the meter path as a string argument.
  harness.send(udp.port, {
    address: '/batchsubscribe',
    args: ['mtrs', '/meters/1', 0, 0, 0],
    types: 'ssiii',
  })
  const batchMeter = await harness.next(
    (message) => message.address === '/meters/1',
    3000,
  )
  assert.ok(batchMeter.message.args[0] instanceof Uint8Array)

  // Renewing the batch subscription must not be treated as an admin write.
  harness.send(udp.port, { address: '/renew', args: ['mtrs'], types: 's' })
  await new Promise((resolve) => setTimeout(resolve, 180))
  assert.equal(
    harness
      .queued()
      .some((message) => message.address === '/mixer-maestro/error'),
    false,
  )

  // Some clients ask with /meters/N and no argument.
  harness.send(udp.port, { address: '/meters/3', args: [], types: '' })
  const directMeter = await harness.next(
    (message) => message.address === '/meters/3',
    3000,
  )
  assert.ok(directMeter.message.args[0] instanceof Uint8Array)

  // An ACL grants this address operator access, so app writes reach the desk.
  harness.send(udp.port, {
    address: '/ch/01/mix/fader',
    args: [0.33],
    types: 'f',
  })
  const changed = await harness.next(
    (message) =>
      message.address === '/ch/01/mix/fader' &&
      Math.abs(Number(message.args[0]) - 0.33) < 1e-6,
    2500,
  )
  assert.ok(changed)

  // /status is a rewritten query reply, not a parameter fan-out. A subscribed
  // client must not also receive the raw desk packet with the console IP.
  harness.send(udp.port, { address: '/status', args: [] })
  const statusAgain = await harness.next(
    (message) => message.address === '/status',
  )
  assert.equal(statusAgain.message.args[1], '127.0.0.1')
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(
    harness.queued().filter((message) => message.address === '/status').length,
    0,
  )

  // Unsubscribing a meter batch stops delivery to that client.
  await waitFor(
    () =>
      clients.find((client) => client.id === clientId)?.meters.includes(1) ===
      true,
  )
  harness.send(udp.port, {
    address: '/unsubscribe',
    args: ['mtrs'],
    types: 's',
  })
  await waitFor(
    () =>
      clients.find((client) => client.id === clientId)?.meters.includes(1) ===
      false,
  )
})

test('a discovery probe that closes early does not take the proxy offline', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  // Discovery sockets are often closed as soon as the request is sent. The
  // resulting ICMP port-unreachable must not be treated as a desk failure.
  for (let index = 0; index < 3; index += 1) {
    const probe = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => probe.bind(0, '127.0.0.1', resolve))
    await new Promise<void>((resolve) => {
      probe.send(
        encodeMessage({ address: '/xinfo', args: [] }),
        udp.port,
        '127.0.0.1',
        () => resolve(),
      )
    })
    probe.close()
  }

  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(status?.state, 'ready')

  const harness = new UdpHarness()
  const clientPort = await harness.open()
  t.after(() => harness.close())
  assert.ok(clientPort > 0)
  harness.send(udp.port, { address: '/xinfo', args: [] })
  const info = await harness.next((message) => message.address === '/xinfo')
  assert.equal(info.message.args[2], 'X32')
})

test('answers /node text queries during a controller sync', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  // A viewer can read node text; these are the queries Mixing Station sends
  // while its sync percentage is climbing.
  harness.send(udp.port, {
    address: '/node',
    args: ['outputs/rec/01'],
    types: 's',
  })
  harness.send(udp.port, {
    address: '/node',
    args: ['ch/01/mix'],
    types: 's',
  })

  const outputs = await harness.next(
    (message) =>
      message.address === 'node' &&
      String(message.args[0]).startsWith('/outputs/rec/01'),
    2500,
  )
  const channel = await harness.next(
    (message) =>
      message.address === 'node' &&
      String(message.args[0]).startsWith('/ch/01/mix'),
    2500,
  )
  assert.ok(outputs)
  assert.ok(channel)

  // Some clients put the path in the address instead of an argument.
  harness.send(udp.port, {
    address: '/node/outputs/rec/02',
    args: [],
    types: '',
  })
  const addressForm = await harness.next(
    (message) =>
      message.address === 'node' &&
      String(message.args[0]).startsWith('/outputs/rec/02'),
    2500,
  )
  assert.ok(addressForm)
})

test('resolves header queries to the console first leaf', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  // The X32 answers /ch/01/mix with one of its leaves, not the requested
  // address; the demo may choose /mix/fader before /mix/on.
  harness.send(udp.port, { address: '/ch/01/mix', args: [] })
  const reply = await harness.next(
    (message) => message.address.startsWith('/ch/01/mix/'),
    2500,
  )
  assert.equal(typeof reply.message.args[0], 'number')
})

test('streams /showdump node lines to the requesting client', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  harness.send(udp.port, { address: '/showdump', args: [] })
  const show = await harness.next(
    (message) =>
      message.address === 'node' &&
      String(message.args[0]).startsWith('/-show/showfile/show'),
    2500,
  )
  const scene = await harness.next(
    (message) =>
      message.address === 'node' &&
      String(message.args[0]).startsWith('/-show/showfile/scene/'),
    2500,
  )
  assert.ok(show)
  assert.ok(scene)

  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(
    harness
      .queued()
      .some((message) => message.address === '/mixer-maestro/error'),
    false,
  )
})

test('forwards NaN FX parameter replies to third-party clients', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  harness.send(udp.port, { address: '/fx/3/par/16', args: [] })
  const reply = await harness.next(
    (message) => message.address === '/fx/3/par/16',
    2500,
  )
  assert.equal(reply.message.types, 'f')
  assert.equal(Number.isNaN(reply.message.args[0]), true)
})

test('mirrors writes into the store without waiting for a desk echo', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')

  await proxy.execute(
    'admin',
    '/ch/01/mix/fader',
    [{ type: 'f', value: 0.42 }],
    false,
  )

  const entry = proxy.storeEntries('/ch/01/mix/fader')[0]
  assert.ok(entry)
  assert.ok(Math.abs(Number(entry.args[0].value) - 0.42) < 1e-6)
})

test('meter subscribers receive parameter fan-out', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  let clients: ClientInfo[] = []
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: (next) => {
        clients = next
      },
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  const clientPort = await harness.open()
  t.after(() => harness.close())
  const clientId = `127.0.0.1:${clientPort}`

  harness.send(udp.port, {
    address: '/meters',
    args: ['/meters/4'],
    types: 's',
  })
  await waitFor(
    () => clients.find((client) => client.id === clientId)?.subscribed === true,
  )

  await proxy.execute(
    'admin',
    '/ch/01/mix/fader',
    [{ type: 'f', value: 0.37 }],
    false,
  )
  const update = await harness.next(
    (message) =>
      message.address === '/ch/01/mix/fader' &&
      Math.abs(Number(message.args[0]) - 0.37) < 1e-6,
    2500,
  )
  assert.ok(update)
})

test('rewrites /status and honours advertised identity overrides', async (t) => {
  const config = makeConfig()
  config.advertiseHost = '192.0.2.55'
  config.advertiseName = 'FOH Proxy'
  config.advertiseModel = 'X32-PROXY'

  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const udp = proxy.udpAddress()
  assert.ok(udp)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  harness.send(udp.port, { address: '/xinfo', args: [] })
  const info = await harness.next((message) => message.address === '/xinfo')
  assert.deepEqual(info.message.args.slice(0, 3), [
    '192.0.2.55',
    'FOH Proxy',
    'X32-PROXY',
  ])

  harness.send(udp.port, { address: '/status', args: [] })
  const reply = await harness.next((message) => message.address === '/status')
  assert.deepEqual(reply.message.args, [
    'active',
    '192.0.2.55',
    'FOH Proxy',
  ])
})

test('binds multiple OSC listeners', async (t) => {
  const config = makeConfig()
  config.oscListeners = ['127.0.0.1:0', '127.0.0.1:0']

  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')

  const addresses = proxy.udpAddresses()
  assert.equal(addresses.length, 2)

  const harness = new UdpHarness()
  await harness.open()
  t.after(() => harness.close())

  for (const address of addresses) {
    harness.send(address.port, { address: '/xinfo', args: [] })
    const info = await harness.next(
      (message) => message.address === '/xinfo',
      2500,
    )
    assert.equal(info.message.args[2], 'X32')
  }
})

test('binds an IPv6 OSC listener when available', async (t) => {
  const config = makeConfig()
  config.oscListeners = ['[::1]:0']

  let status: XRemoteStatus | null = null
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: () => {},
    },
  )

  try {
    await proxy.start()
  } catch {
    // IPv6 loopback is not available in every environment.
    return
  }
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')
  const address = proxy.udpAddress()
  assert.ok(address)
  assert.ok(address.address.includes(':'))

  const socket = dgram.createSocket('udp6')
  t.after(() => socket.close())
  await new Promise<void>((resolve) => socket.bind(0, '::1', resolve))

  const reply = await new Promise<OscMessage>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 2500)
    socket.on('message', (data) => {
      for (const message of decodePacket(new Uint8Array(data))) {
        if (message.address !== '/xinfo') continue
        clearTimeout(timer)
        resolve(message)
      }
    })
    socket.send(
      encodeMessage({ address: '/xinfo', args: [] }),
      address.port,
      '::1',
    )
  })

  assert.equal(reply.args[2], 'X32')
})

test('serves raw OSC over a WebSocket transport', async (t) => {
  const config = makeConfig()
  let status: XRemoteStatus | null = null
  let clients: ClientInfo[] = []
  const proxy = new XRemoteProxy(
    config,
    new Auth(config.users, config.sessionSecret, 1),
    {
      onParam: () => {},
      onMeter: () => {},
      onStatus: (next) => {
        status = next
      },
      onClients: (next) => {
        clients = next
      },
    },
  )

  await proxy.start()
  t.after(() => proxy.stop())
  await waitFor(() => status?.state === 'ready')

  const sent: Uint8Array[] = []
  const fake = {
    readyState: 1,
    send(data: Buffer) {
      sent.push(new Uint8Array(data))
    },
    close() {},
  } as unknown as WebSocket

  const id = proxy.addWebOscClient(
    fake,
    { name: 'web-user', role: 'admin' },
    '127.0.0.1',
  )
  assert.ok(id)
  await waitFor(() => clients.some((client) => client.id === id))

  proxy.handleWebOscData(id, encodeMessage({ address: '/xinfo', args: [] }))
  await waitFor(() => sent.length > 0)
  const info = sent
    .flatMap((packet) => decodePacket(packet))
    .find((message) => message.address === '/xinfo')
  assert.equal(info?.args[2], 'X32')

  sent.length = 0
  proxy.handleWebOscData(id, encodeMessage({ address: '/xremote', args: [] }))
  await waitFor(() => sent.length > 0)
  const cached = sent
    .flatMap((packet) => decodePacket(packet))
    .find((message) => message.address === '/ch/01/config/name')
  assert.equal(cached?.args[0], 'Kick')

  proxy.removeWebOscClient(id)
  await waitFor(() => !clients.some((client) => client.id === id))
})

test('configured frame ancestors keep same-origin embedding allowed', () => {
  assert.equal(frameAncestorsPolicy([]), "'self'")
  assert.equal(
    frameAncestorsPolicy(['https://10.88.8.4:8899']),
    "'self' https://10.88.8.4:8899",
  )
  assert.equal(
    frameAncestorsPolicy(["'self'", 'https://service.example']),
    "'self' https://service.example",
  )
})
