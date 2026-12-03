import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { decodePacket, encodeMessage } from '../packages/core/osc.ts'
import { parseIdentity } from '../packages/core/x32/identity.ts'
import {
  broadcastAddress,
  cidrNotation,
  scanConsoles,
} from '../packages/core/x32/discover.ts'

test('broadcast and CIDR maths', () => {
  assert.equal(broadcastAddress('192.168.1.23', '255.255.255.0'), '192.168.1.255')
  assert.equal(broadcastAddress('10.0.5.9', '255.255.0.0'), '10.0.255.255')
  assert.equal(broadcastAddress('not-an-ip', '255.255.255.0'), null)
  assert.equal(cidrNotation('192.168.1.23', '255.255.255.0'), '192.168.1.0/24')
  assert.equal(cidrNotation('10.0.5.9', '255.255.255.240'), '10.0.5.0/28')
})

test('xinfo identity parsing handles the real console shape', () => {
  assert.deepEqual(
    parseIdentity(['10.88.8.160', 'X32RACK-02-EA-B8', 'X32RACK', '4.13']),
    {
      name: 'X32RACK-02-EA-B8',
      model: 'X32RACK',
      firmware: '4.13',
    },
  )
})

test('scan finds a console that answers /xinfo', async (t) => {
  const server = dgram.createSocket('udp4')

  server.on('message', (data, remote) => {
    const [message] = decodePacket(new Uint8Array(data))
    if (message?.address !== '/xinfo') return
    server.send(
      encodeMessage({
        address: '/xinfo',
        args: ['127.0.0.1', 'Mock X32', 'X32', '4.06'],
      }),
      remote.port,
      remote.address,
    )
  })

  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  t.after(() => server.close())

  const result = await scanConsoles({
    targets: [{ address: '127.0.0.1', label: 'loopback' }],
    port,
    timeoutMs: 250,
  })

  assert.equal(result.consoles.length, 1)
  assert.equal(result.consoles[0].host, '127.0.0.1')
  assert.equal(result.consoles[0].name, 'Mock X32')
  assert.equal(result.consoles[0].model, 'X32')
  assert.equal(result.consoles[0].firmware, '4.06')
  assert.deepEqual(result.networks, ['loopback'])
})
