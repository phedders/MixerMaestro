import assert from 'node:assert/strict'
import net from 'node:net'
import test from 'node:test'
import { SqDesk } from '../apps/proxy/server/sq-desk.ts'
import { SqAdapter } from '../apps/proxy/server/mixer-adapter.ts'

test('SQ MIDI TCP transport sends NRPN and decodes its reply', async (t) => {
  const received: number[][] = []
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      received.push([...chunk])
      socket.write(
        Buffer.from([
          0xb0, 99, 0x40,
          0xb0, 98, 0x00,
          0xb0, 6, 0x76,
          0xb0, 38, 0x5c,
        ]),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  t.after(() => server.close())

  const desk = new SqDesk(
    {
      host: '127.0.0.1',
      port,
      drainMs: 40,
    },
    {
      onParam: () => {},
      onMeter: () => {},
      onFatal: (reason) => {
        throw new Error(reason)
      },
    },
  )
  t.after(() => desk.stop())

  await desk.start()
  const reply = await desk.query('/nrpn/64/0', { timeoutMs: 1000 })
  assert.deepEqual(reply.args, [(0x76 << 7) | 0x5c])
  assert.ok(received.some((bytes) => bytes.includes(0x40) && bytes.includes(0x60)))

  const adapter = new SqAdapter()
  const canonical = adapter.toCanonical(reply)
  assert.equal(canonical?.address, '/ch/01/mix/fader')
  assert.ok(Math.abs(Number(canonical?.args[0]) - 0.75) < 0.01)

  received.length = 0
  desk.send('/nrpn/64/0', [(0x76 << 7) | 0x5c])
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.deepEqual(received.at(-1), [
    0xb0, 99, 0x40,
    0xb0, 98, 0x00,
    0xb0, 6, 0x76,
    0xb0, 38, 0x5c,
  ])
})
