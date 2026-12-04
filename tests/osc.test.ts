import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decodeBundle,
  decodeMessage,
  encodeBundle,
  encodeMessage,
} from '../packages/core/osc.ts'

test('encodes a simple message with int32 padding', () => {
  const packet = encodeMessage({ address: '/a', args: [1] })

  assert.equal(packet.length, 12)
  assert.deepEqual([...packet], [
    0x2f, 0x61, 0x00, 0x00, // "/a"
    0x2c, 0x69, 0x00, 0x00, // ",i"
    0x00, 0x00, 0x00, 0x01, // 1
  ])
})

test('round trips strings, floats and ints', () => {
  const message = {
    address: '/ch/01/config/name',
    args: ['Kick', 0.75, -12],
  }
  const decoded = decodeMessage(encodeMessage(message))
  assert.equal(decoded.address, message.address)
  assert.equal(decoded.args[0], 'Kick')
  assert.ok(Math.abs(Number(decoded.args[1]) - 0.75) < 1e-6)
  assert.equal(decoded.args[2], -12)
})

test('round trips blobs', () => {
  const payload = new Uint8Array([1, 2, 3, 4, 5])
  const decoded = decodeMessage(
    encodeMessage({ address: '/meters', args: [payload] }),
  )

  assert.deepEqual(decoded.args[0], payload)
})

test('round trips bundles', () => {
  const bundle = encodeBundle(
    [
      { address: '/ch/01/mix/on', args: [1] },
      { address: '/ch/01/mix/fader', args: [0.5] },
    ],
    0,
  )

  const decoded = decodeBundle(bundle)
  assert.equal(decoded.messages.length, 2)
  assert.equal(decoded.messages[0].address, '/ch/01/mix/on')
  assert.ok(Math.abs(Number(decoded.messages[1].args[0]) - 0.5) < 1e-6)
})

test('preserves int and float tags through a decode/encode round trip', () => {
  const packet = encodeMessage({
    address: '/ch/01/mix/fader',
    args: [1],
    types: 'f',
  })
  const decoded = decodeMessage(packet)
  assert.equal(decoded.types, 'f')
  assert.equal(decoded.args[0], 1)

  const reencoded = encodeMessage(decoded)
  const again = decodeMessage(reencoded)
  assert.equal(again.types, 'f')
  assert.equal(again.args[0], 1)

  const integer = decodeMessage(
    encodeMessage({ address: '/ch/01/mix/on', args: [1], types: 'i' }),
  )
  assert.equal(integer.types, 'i')
  assert.equal(integer.args[0], 1)
})

test('rejects a mismatched type string', () => {
  assert.throws(() =>
    encodeMessage({ address: '/a', args: [1, 2], types: 'f' }),
  )
  assert.throws(() =>
    encodeMessage({ address: '/a', args: [1], types: 'x' }),
  )
  assert.throws(() =>
    encodeMessage({ address: '/a', args: ['text'], types: 'f' }),
  )
})

test('rejects addresses without a leading slash', () => {
  assert.throws(() => encodeMessage({ address: 'ch/01', args: [] }))
})

test('decodes untagged no-argument messages used by some X32 clients', () => {
  const encoder = new TextEncoder()
  const packet = (address: string, padded: boolean) => {
    const bytes = encoder.encode(address)
    const length = padded ? Math.ceil((bytes.length + 1) / 4) * 4 : bytes.length + 1
    const data = new Uint8Array(length)
    data.set(bytes)
    return data
  }

  assert.deepEqual(decodeMessage(packet('/xinfo', true)), {
    address: '/xinfo',
    args: [],
    types: '',
  })
  assert.deepEqual(decodeMessage(packet('/xremote', false)), {
    address: '/xremote',
    args: [],
    types: '',
  })
  assert.throws(() => decodeMessage(packet('/xinfo', true).slice(0, 4)))
})

test('can encode the X32 legacy bare "node" reply address', () => {
  const packet = encodeMessage(
    { address: 'node', args: ['/ch/01/mix ON\n'], types: 's' },
    { allowBareAddress: true },
  )
  const decoded = decodeMessage(packet)
  assert.equal(decoded.address, 'node')
  assert.deepEqual(decoded.args, ['/ch/01/mix ON\n'])
  assert.throws(() => encodeMessage({ address: 'node', args: [] }))
})

test('round trips the NaN floats used by unused FX parameters', () => {
  const decoded = decodeMessage(
    encodeMessage({ address: '/fx/3/par/16', args: [Number.NaN], types: 'f' }),
  )
  assert.equal(decoded.types, 'f')
  assert.equal(Number.isNaN(decoded.args[0]), true)
})
