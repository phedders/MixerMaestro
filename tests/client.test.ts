import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { decodePacket, encodeMessage } from '../shared/osc.ts'
import { X32Client } from '../server/x32/client.ts'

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
