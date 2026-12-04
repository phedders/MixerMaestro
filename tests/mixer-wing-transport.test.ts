import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { dbToLevel } from '../packages/core/level.ts'
import { decodePacket, encodeMessage } from '../packages/core/osc.ts'
import { Desk } from '../apps/proxy/server/desk.ts'
import { WingAdapter } from '../apps/proxy/server/mixer-adapter.ts'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('WING UDP transport uses /? identity, subscriptions and translated replies', async (t) => {
  const adapter = new WingAdapter()
  const server = dgram.createSocket('udp4')
  const subscriptions: string[] = []
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  t.after(() => server.close())

  server.on('message', (data, remote) => {
    for (const message of decodePacket(new Uint8Array(data))) {
      if (message.address === '/?') {
        server.send(
          encodeMessage({
            address: '/?',
            args: ['WING', '127.0.0.1', 'PGM', 'ngc-full', 'SN', '1.0'],
            types: 'ssssss',
          }),
          remote.port,
          remote.address,
        )
      } else if (message.address.startsWith('/%')) {
        subscriptions.push(message.address)
      } else if (message.address === '/ch/1/fdr') {
        server.send(
          encodeMessage({
            address: '/ch/1/fdr',
            args: ['-6.0', -6],
            types: 'sf',
          }),
          remote.port,
          remote.address,
        )
      }
    }
  })

  const canonical: string[] = []
  const desk = new Desk(
    {
      host: '127.0.0.1',
      port,
      xremoteIntervalMs: 500,
      meterIntervalMs: 7000,
      meterBanks: [],
      identityPath: '/?',
      parseIdentity: (args) => adapter.parseIdentity(args),
      subscriptionPath: (localPort) => adapter.subscription(localPort).address,
      healthPath: adapter.health().address,
      supportsMeters: false,
    },
    {
      onParam: (message) => {
        const translated = adapter.toCanonical(message)
        if (translated) canonical.push(translated.address)
      },
      onMeter: () => {},
      onFatal: (reason) => {
        throw new Error(reason)
      },
    },
  )
  t.after(() => desk.stop())

  const identity = await desk.start()
  assert.equal(identity.name, 'PGM')
  assert.equal(identity.model, 'ngc-full')
  assert.equal(identity.firmware, '1.0')

  await sleep(120)
  assert.ok(subscriptions.some((address) => address.startsWith('/%')))
  assert.ok(subscriptions.some((address) => address.endsWith('/*s~')))

  const reply = await desk.query('/ch/1/fdr', { timeoutMs: 1000 })
  const fader = adapter.toCanonical(reply)
  assert.equal(fader?.address, '/ch/01/mix/fader')
  assert.ok(Math.abs(Number(fader?.args[0]) - dbToLevel(-6)) < 0.0001)
  assert.ok(canonical.includes('/ch/01/mix/fader'))
})
