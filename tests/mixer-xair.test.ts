import assert from 'node:assert/strict'
import test from 'node:test'
import { createMixerAdapter } from '../apps/proxy/server/mixer-adapter.ts'
import {
  decodeXAirMeterBlob,
} from '../packages/core/x32/meters.ts'
import { profileForMixer } from '../packages/core/mixers.ts'

test('X-Air profile uses port 10024 and XR18-sized counts', () => {
  const profile = profileForMixer('xair')
  assert.equal(profile.defaultPort, 10024)
  assert.equal(profile.identityPath, '/xinfo')
  assert.equal(profile.channels, 16)
  assert.equal(profile.buses, 6)
  assert.equal(profile.dcas, 4)
  assert.equal(profile.fx, 4)
  assert.equal(profile.matrices, 0)
  assert.equal(profile.meterFormat, 'xair')
})

test('X-Air adapter translates unpadded bus and FX indices', () => {
  const adapter = createMixerAdapter('xair')

  const bus = adapter.toNative('/bus/03/mix/fader', [0.5])
  assert.equal(bus?.address, '/bus/3/mix/fader')
  assert.deepEqual(bus?.args, [0.5])

  const fx = adapter.toNative('/fx/03/type', [1])
  assert.equal(fx?.address, '/fx/3/type')

  assert.equal(adapter.toNative('/mtx/01/mix/fader', [0.5]), null)

  const canonicalBus = adapter.toCanonical({
    address: '/bus/2/mix/on',
    args: [1],
    types: 'i',
  })
  assert.equal(canonicalBus.address, '/bus/02/mix/on')

  const canonicalFx = adapter.toCanonical({
    address: '/fx/1/type',
    args: [7],
    types: 'i',
  })
  assert.equal(canonicalFx.address, '/fx/01/type')
})

test('decodes X-Air int16 dBFS meter blobs', () => {
  const blob = new Uint8Array(12)
  const view = new DataView(blob.buffer)
  view.setUint32(0, 4, false)
  view.setUint32(4, 2, true)
  view.setInt16(8, -6 * 256, true)
  view.setInt16(10, 0, true)

  const values = decodeXAirMeterBlob(blob)
  assert.equal(values.length, 2)
  assert.ok(Math.abs(values[0] - 0.501187) < 1e-4)
  assert.ok(Math.abs(values[1] - 1) < 1e-9)
})
