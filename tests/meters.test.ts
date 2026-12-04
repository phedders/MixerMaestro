import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyMeterPacket,
  createMeterState,
  decodeMeterBlob,
  meterSnapshot,
} from '../packages/core/x32/meters.ts'

function meterBlob(values: number[], style: 'count' | 'doc' | 'raw' = 'count') {
  if (style === 'raw') {
    const bytes = new Uint8Array(values.length * 4)
    const view = new DataView(bytes.buffer)
    values.forEach((value, index) => view.setFloat32(index * 4, value, true))
    return bytes
  }

  const header = style === 'doc' ? 8 : 4
  const bytes = new Uint8Array(header + values.length * 4)
  const view = new DataView(bytes.buffer)
  if (style === 'doc') view.setUint32(0, bytes.length, false)
  view.setUint32(header - 4, values.length, true)
  values.forEach((value, index) =>
    view.setFloat32(header + index * 4, value, true),
  )
  return bytes
}

test('meter blobs decode the console format and the documented header', () => {
  assert.deepEqual(decodeMeterBlob(meterBlob([0, 0.5, 1.25])), [0, 0.5, 1.25])
  assert.deepEqual(decodeMeterBlob(meterBlob([0, 2, 0.25], 'doc')), [
    0, 2, 0.25,
  ])
  assert.deepEqual(decodeMeterBlob(meterBlob([0.1, 0.2], 'raw')), [
    0.10000000149011612, 0.20000000298023224,
  ])
  assert.deepEqual(decodeMeterBlob(new Uint8Array([])), [])
})

test('meter banks map onto channels, buses, mains, outputs and fx', () => {
  const state = createMeterState()
  const mix = Array.from({ length: 49 }, (_, index) => index / 100)
  mix[22] = 0.7
  mix[23] = 0.9
  mix[24] = 0.4

  assert.equal(applyMeterPacket(state, '/meters/2', mix), true)
  assert.equal(state.buses[0], 0)
  assert.equal(state.buses[4], 0.04)
  assert.equal(state.matrices[1], 0.17)
  assert.equal(state.mainL, 0.7)
  assert.equal(state.mainR, 0.9)
  assert.equal(state.mainSt, 0.9)
  assert.equal(state.mainM, 0.4)

  const io = Array.from({ length: 82 }, (_, index) => index / 200)
  assert.equal(applyMeterPacket(state, '/meters/4', io), true)
  assert.equal(state.channels[7], 0.035)
  assert.equal(state.aux[0], 0.16)
  assert.equal(state.aux[7], 0.195)
  assert.equal(state.outputs[0], 0.2)
  assert.equal(state.outputs[15], 0.275)

  const fx = Array.from({ length: 32 }, (_, index) => index / 100)
  assert.equal(applyMeterPacket(state, '/meters/9', fx), true)
  assert.equal(state.fx[0], 0.03)
  assert.equal(state.fx[7], 0.31)

  const snap = meterSnapshot(state, 1234)
  assert.equal(snap.at, 1234)
  assert.equal(snap.mainSt, 0.9)
  assert.deepEqual(snap.fx, state.fx)
  assert.deepEqual(snap.aux, state.aux)
  assert.notEqual(snap.channels, state.channels)
})
