import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { decodePacket, encodeMessage } from '../packages/core/osc.ts'
import { Desk } from '../apps/proxy/server/desk.ts'
import { XAirAdapter } from '../apps/proxy/server/mixer-adapter.ts'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('X-Air UDP transport translates bus paths and decodes int16 meters', async (t) => {
  const adapter = new XAirAdapter()
  const server = dgram.createSocket('udp4')
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  t.after(() => server.close())

  const meterBlob = new Uint8Array(12)
  const view = new DataView(meterBlob.buffer)
  view.setUint32(0, 4, false)
  view.setUint32(4, 2, true)
  view.setInt16(8, -6 * 256, true)
  view.setInt16(10, 0, true)

  server.on('message', (data, remote) => {
    for (const message of decodePacket(new Uint8Array(data))) {
      if (message.address === '/xinfo') {
        server.send(
          encodeMessage({
            address: '/xinfo',
            args: ['127.0.0.1', 'XR18', 'XR18', '1.17'],
            types: 'ssss',
          }),
          remote.port,
          remote.address,
        )
      } else if (message.address === '/bus/1/mix/fader') {
        server.send(
          encodeMessage({
            address: '/bus/1/mix/fader',
            args: [0.5],
            types: 'f',
          }),
          remote.port,
          remote.address,
        )
      } else if (message.address === '/meters') {
        server.send(
          encodeMessage({
            address: '/meters/1',
            args: [meterBlob],
            types: 'b',
          }),
          remote.port,
          remote.address,
        )
      }
    }
  })

  let meter: number[] = []
  const desk = new Desk(
    {
      host: '127.0.0.1',
      port,
      xremoteIntervalMs: 500,
      meterIntervalMs: 7000,
      meterBanks: [1],
      identityPath: '/xinfo',
      parseIdentity: (args) => adapter.parseIdentity(args),
      subscriptionPath: () => '/xremote',
      healthPath: '/xinfo',
      supportsMeters: true,
      meterFormat: 'xair',
    },
    {
      onParam: () => {},
      onMeter: (_bank, values) => {
        meter = values
      },
      onFatal: (reason) => {
        throw new Error(reason)
      },
    },
  )
  t.after(() => desk.stop())

  const identity = await desk.start()
  assert.equal(identity.name, 'XR18')
  assert.equal(identity.model, 'XR18')
  assert.equal(identity.firmware, '1.17')

  const native = adapter.toNative('/bus/01/mix/fader', [0.4])
  assert.equal(native?.address, '/bus/1/mix/fader')

  const reply = await desk.query('/bus/1/mix/fader', { timeoutMs: 1000 })
  const canonical = adapter.toCanonical(reply)
  assert.equal(canonical.address, '/bus/01/mix/fader')
  assert.equal(canonical.args[0], 0.5)

  await sleep(150)
  assert.equal(meter.length, 2)
  assert.ok(Math.abs(meter[0] - 0.501187) < 1e-4)
  assert.ok(Math.abs(meter[1] - 1) < 1e-9)
})
