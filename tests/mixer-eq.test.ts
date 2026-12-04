import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bandResponseDb,
  combinedDb,
  lowCutDb,
} from '../apps/mixer/src/components/ChannelEqModal.tsx'

const band = {
  index: 0,
  type: 2,
  typeLabel: 'PEQ',
  freq: 1000,
  gain: 6,
  q: 1.4,
}

test('peaking EQ creates a boost at its centre frequency', () => {
  const response = bandResponseDb(band, 1000)
  assert.ok(response > 5 && response <= 6.1, `unexpected ${response} dB`)
  assert.ok(Math.abs(bandResponseDb(band, 40)) < 0.5)
})

test('combined response adds low-cut attenuation', () => {
  const flat = combinedDb([], 30)
  const filtered = combinedDb([], 30, { on: true, freq: 100, slope: 24 })
  assert.equal(flat, 0)
  assert.ok(filtered < -20)
  assert.equal(combinedDb([], 30, { on: false, freq: 100, slope: 24 }), 0)
})

test('low-cut response gets stronger below the cutoff', () => {
  const near = lowCutDb(80, 100, 12, true)
  const far = lowCutDb(20, 100, 12, true)
  assert.ok(near < 0)
  assert.ok(far < near)
})
