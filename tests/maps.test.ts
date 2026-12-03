import assert from 'node:assert/strict'
import test from 'node:test'
import {
  channelSourceLabel,
  colorFor,
  outputSourceLabel,
  parseChannelSource,
  parseInsertSelection,
  parseOutputSource,
} from '../packages/core/x32/maps.ts'

test('channel source enums round trip', () => {
  const values = [1, 12, 32, 33, 39, 41, 48, 49, 64]
  for (const value of values) {
    assert.equal(parseChannelSource(channelSourceLabel(value)), value)
  }

  assert.equal(parseChannelSource('In07'), 7)
  assert.equal(parseChannelSource('Aux 3'), 35)
  assert.equal(parseChannelSource('Bus 04'), 52)
  assert.equal(parseChannelSource('Fx 2R'), 44)
})

test('output source enums round trip', () => {
  const values = [1, 2, 3, 4, 19, 20, 25, 26, 57, 66, 73]
  for (const value of values) {
    assert.equal(parseOutputSource(outputSourceLabel(value)), value)
  }

  assert.equal(parseOutputSource('Main L'), 1)
  assert.equal(parseOutputSource('MixBus 03'), 6)
  assert.equal(parseOutputSource('DirectOut Ch 07'), 32)
  assert.equal(parseOutputSource('Matrix 2'), 21)
})

test('insert selections map to FX slots and aux labels', () => {
  assert.deepEqual(parseInsertSelection(0), { slot: null, label: null })
  assert.deepEqual(parseInsertSelection(1), { slot: 1, label: 'FX1 L' })
  assert.deepEqual(parseInsertSelection('FX8R'), { slot: 8, label: 'FX8 R' })
  assert.deepEqual(parseInsertSelection(17), { slot: null, label: 'Aux 1' })
  assert.deepEqual(parseInsertSelection('FX 2 L'), { slot: 2, label: 'FX2 L' })
})

test('colour names and indexes resolve to hex', () => {
  assert.equal(colorFor(1), '#e05252')
  assert.equal(colorFor('GN'), '#7ac943')
  assert.equal(colorFor(undefined), '#5b6b72')
})
