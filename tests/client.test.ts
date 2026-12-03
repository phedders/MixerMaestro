import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { decodePacket, encodeMessage } from '../packages/core/osc.ts'
import { X32Client } from '../packages/core/x32/client.ts'

function startMockConsole(values: Map<string, Array<string | number>>) {
  const socket = dgram.createSocket('udp4')

  socket.on('message', (data, remote) => {
    const [message] = decodePacket(new Uint8Array(data))
    if (!message) return

    let args: Array<string | number> | undefined
    if (message.address === '/xinfo') {
      args = ['Test X32', 'X32', '4.06']
    } else if (message.address === '/xremote') {
      return
    } else {
      args = values.get(message.address)
    }

    if (!args) return
    const reply = encodeMessage({ address: message.address, args })
    socket.send(reply, remote.port, remote.address)
  })

  return new Promise<dgram.Socket>((resolve) => {
    socket.bind(0, '127.0.0.1', () => resolve(socket))
  })
}

test('client handshakes and downloads parameters over UDP', async (t) => {
  const values = new Map<string, Array<string | number>>([
    ['/ch/01/config/name', ['Kick']],
    ['/ch/01/mix/fader', [0.75]],
    ['/ch/01/mix/on', [1]],
    ['/bus/01/config/name', ['Drums']],
  ])
  const server = await startMockConsole(values)
  const port = (server.address() as { port: number }).port

  const client = new X32Client('127.0.0.1', port)
  t.after(() => {
    client.close()
    server.close()
  })

  const identity = await client.connect()
  assert.equal(identity.model, 'X32')
  assert.equal(identity.firmware, '4.06')

  const args = await client.query('/ch/01/mix/fader')
  assert.ok(Math.abs(Number(args[0]) - 0.75) < 1e-6)

  const progress: number[] = []
  const { raw, missing } = await client.download(
    [...values.keys(), '/ch/02/config/name'],
    (done) => progress.push(done),
  )

  assert.equal(raw.get('/ch/01/config/name')?.[0], 'Kick')
  assert.equal(raw.get('/bus/01/config/name')?.[0], 'Drums')
  assert.deepEqual(missing, ['/ch/02/config/name'])
  assert.equal(progress.at(-1), 5)
})

test('client fails cleanly when no console answers', async () => {
  const client = new X32Client('127.0.0.1', 1)
  try {
    await assert.rejects(client.connect(), /No \/xinfo reply/)
  } finally {
    client.close()
  }
})

function meterBlob(values: number[]): Uint8Array {
  const bytes = new Uint8Array(4 + values.length * 4)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, values.length, true)
  values.forEach((value, index) =>
    view.setFloat32(4 + index * 4, value, true),
  )
  return bytes
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 1500),
    ),
  ])
}

test('client forwards console pushes and meter blobs', async (t) => {
  const socket = dgram.createSocket('udp4')
  let remote: { port: number; address: string } | null = null

  const reply = (address: string, args: Array<string | number | Uint8Array>) => {
    if (!remote) return
    socket.send(
      encodeMessage({ address, args }),
      remote.port,
      remote.address,
    )
  }

  socket.on('message', (data, rinfo) => {
    remote = { port: rinfo.port, address: rinfo.address }
    const [message] = decodePacket(new Uint8Array(data))
    if (!message) return

    if (message.address === '/xinfo') {
      reply('/xinfo', ['127.0.0.1', 'Mock X32', 'X32', '4.06'])
    } else if (message.address === '/meters') {
      const values = Array.from({ length: 49 }, () => 0)
      values[22] = 0.5
      reply('/meters/2', [meterBlob(values)])
    }
  })

  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
  const port = (socket.address() as { port: number }).port

  const client = new X32Client('127.0.0.1', port)
  t.after(() => {
    client.close()
    socket.close()
  })

  await client.connect()

  const pushed = withTimeout(
    new Promise<{ address: string; args: unknown[] }>((resolve) => {
      client.onParam = (address, args) => resolve({ address, args })
    }),
    'console push',
  )
  reply('/ch/01/mix/fader', [0.5])
  const param = await pushed
  assert.equal(param.address, '/ch/01/mix/fader')
  assert.equal(Number(param.args[0]), 0.5)

  const meters = withTimeout(
    new Promise<{ address: string; values: number[] }>((resolve) => {
      client.startMeters((address, values) => resolve({ address, values }))
    }),
    'meter packet',
  )
  const meter = await meters
  assert.equal(meter.address, '/meters/2')
  assert.equal(meter.values.length, 49)
  assert.equal(meter.values[22], 0.5)
})
