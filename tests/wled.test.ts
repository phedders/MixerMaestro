import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import test from 'node:test'
import { profileForMixer } from '../packages/core/mixers.ts'
import {
  WledOutput,
  defaultWledConfig,
  encodeArtNet,
  encodeDdp,
  encodeDnrgb,
  encodeDrgb,
  encodeE131,
  normalizeWledConfig,
} from '../apps/proxy/server/wled.ts'

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('normalizes WLED defaults, sources and protocol ports', () => {
  assert.equal(defaultWledConfig().enabled, false)

  const ddp = normalizeWledConfig({
    enabled: true,
    host: '192.0.2.50',
    protocol: 'ddp',
    leds: 120,
    sources: [
      { kind: 'bus', index: 2 },
      { kind: 'main', index: 0 },
    ],
    gradient: ['#000000', '#ffffff'],
  })
  assert.equal(ddp.port, 4048)
  assert.equal(ddp.leds, 120)
  assert.deepEqual(ddp.sources, [
    { kind: 'bus', index: 2 },
    { kind: 'main', index: 0 },
  ])
  assert.deepEqual(ddp.gradient, ['#000000', '#ffffff'])

  assert.equal(
    normalizeWledConfig({ enabled: true, host: 'x', protocol: 'e131' }).port,
    5568,
  )
  assert.equal(
    normalizeWledConfig({ enabled: true, host: 'x', protocol: 'artnet' }).port,
    6454,
  )
  assert.throws(
    () => normalizeWledConfig({ enabled: true, protocol: 'drgb' }),
    /host is required/,
  )
})

test('encodes WLED realtime, DDP, E1.31 and Art-Net packets', () => {
  const pixels = new Uint8Array([255, 0, 0, 0, 255, 0])

  const drgb = encodeDrgb(pixels, 2)
  assert.equal(drgb.length, 1)
  assert.deepEqual([...drgb[0].subarray(0, 8)], [2, 2, 255, 0, 0, 0, 255, 0])

  const long = new Uint8Array(600 * 3)
  const dnrgb = encodeDnrgb(long, 2)
  assert.equal(dnrgb.length, 2)
  assert.equal(dnrgb[0][0], 4)
  assert.equal(dnrgb[0].readUInt16BE(2), 0)
  assert.equal(dnrgb[1].readUInt16BE(2), 480)

  const ddp = encodeDdp(pixels, 7)
  assert.equal(ddp.packets.length, 1)
  assert.equal(ddp.packets[0][0], 0x40)
  assert.equal(ddp.packets[0][1], 7)
  assert.equal(ddp.packets[0][2], 0x0b)
  assert.equal(ddp.packets[0].readUInt16BE(8), 6)
  assert.deepEqual([...ddp.packets[0].subarray(10)], [...pixels])

  const e131 = encodeE131(pixels, 1, 3)
  assert.equal(e131.packets.length, 1)
  assert.equal(e131.packets[0].length, 638)
  assert.equal(e131.packets[0].readUInt16BE(0), 16)
  assert.equal(e131.packets[0].readUInt32BE(18), 4)
  assert.equal(e131.packets[0].readUInt16BE(113), 1)
  assert.equal(e131.packets[0][111], 3)
  assert.deepEqual([...e131.packets[0].subarray(126, 132)], [...pixels])

  const artnet = encodeArtNet(pixels, 1, 3)
  assert.equal(artnet.packets.length, 1)
  assert.equal(artnet.packets[0].toString('latin1', 0, 8), 'Art-Net\0')
  assert.equal(artnet.packets[0].readUInt16LE(8), 0x5000)
  assert.equal(artnet.packets[0].readUInt16BE(10), 14)
  assert.equal(artnet.packets[0][12], 3)
  assert.equal(artnet.packets[0].readUInt16BE(16), 6)
  assert.deepEqual([...artnet.packets[0].subarray(18)], [...pixels])
})

test('maps a selected channel meter to DRGB pixels', async (t) => {
  const server = dgram.createSocket('udp4')
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  t.after(() => server.close())

  const packets: Buffer[] = []
  server.on('message', (data) => packets.push(Buffer.from(data)))

  const output = new WledOutput(
    normalizeWledConfig({
      enabled: true,
      protocol: 'drgb',
      host: '127.0.0.1',
      port,
      leds: 10,
      sources: [{ kind: 'channel', index: 1 }],
      style: 'bar',
      minDb: -60,
      maxDb: 0,
      fps: 40,
      gamma: 1,
    }),
    { profile: profileForMixer('x32') },
  )
  t.after(() => output.stop())
  output.start()

  const values = new Array(56).fill(0)
  values[0] = 0.5
  output.update(4, values)
  await wait(150)
  output.stop()

  assert.ok(packets.length > 0)
  const packet = packets[packets.length - 1]
  assert.equal(packet[0], 2)
  assert.equal(packet.length, 2 + 10 * 3)
  const lit = Array.from({ length: 10 }, (_, index) =>
    packet[2 + index * 3] + packet[3 + index * 3] + packet[4 + index * 3],
  ).filter((value) => value > 0).length
  assert.ok(lit >= 8)
})
