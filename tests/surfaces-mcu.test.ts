import assert from 'node:assert/strict'
import test from 'node:test'
import {
  McuDecoder,
  encodeMcuButtonLed,
  encodeMcuFader,
  encodeMcuScribble,
  encodeMcuScribbleColors,
} from '../apps/surfaces/server/mcu.ts'

test('sign-bit encoders map 65 to one step anticlockwise', () => {
  const decoder = new McuDecoder('signbit')
  const anticlockwise = decoder.push(new Uint8Array([0xb0, 16, 65]))
  assert.equal(anticlockwise[0].type, 'encoder')
  if (anticlockwise[0].type === 'encoder') {
    assert.equal(anticlockwise[0].delta, -1)
  }

  const clockwise = decoder.push(new Uint8Array([0xb0, 16, 1]))
  assert.equal(clockwise[0].type, 'encoder')
  if (clockwise[0].type === 'encoder') {
    assert.equal(clockwise[0].delta, 1)
  }
})

test('encodes and decodes motor faders including the master fader', () => {
  assert.deepEqual([...encodeMcuFader(0, 0.5)], [0xe0, 0x00, 0x40])
  assert.deepEqual([...encodeMcuFader(8, 1)], [0xe8, 0x7f, 0x7f])

  const decoder = new McuDecoder()
  const events = decoder.push(encodeMcuFader(3, 0.25))
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'fader')
  if (events[0].type !== 'fader') return
  assert.equal(events[0].index, 3)
  assert.ok(Math.abs(events[0].value - 0.25) < 0.001)
  assert.equal(events[0].raw, 4096)
})

test('maps per-channel and transport buttons', () => {
  const decoder = new McuDecoder()
  const mute = decoder.push(new Uint8Array([0x90, 16, 0x7f]))
  assert.deepEqual(mute[0], {
    type: 'button',
    control: 'mute',
    index: 0,
    note: 16,
    pressed: true,
    velocity: 0x7f,
  })

  const bank = decoder.push(new Uint8Array([0x90, 46, 0x7f]))
  assert.equal(bank[0].type, 'button')
  if (bank[0].type === 'button') {
    assert.equal(bank[0].control, 'bank-left')
    assert.equal(bank[0].index, undefined)
  }

  const forward = decoder.push(new Uint8Array([0x90, 92, 0x7f]))
  assert.equal(forward[0].type, 'button')
  if (forward[0].type === 'button') {
    assert.equal(forward[0].control, 'transport-forward')
  }

  const release = decoder.push(new Uint8Array([0x80, 16, 0x00]))
  assert.equal(release[0].type, 'button')
  if (release[0].type === 'button') assert.equal(release[0].pressed, false)
})

test('decodes relative encoder movement', () => {
  const decoder = new McuDecoder()
  const clockwise = decoder.push(new Uint8Array([0xb0, 16, 3]))
  assert.equal(clockwise[0].type, 'encoder')
  if (clockwise[0].type === 'encoder') {
    assert.equal(clockwise[0].index, 0)
    assert.equal(clockwise[0].delta, 3)
  }

  const anticlockwise = decoder.push(new Uint8Array([0xb0, 17, 0x7f]))
  assert.equal(anticlockwise[0].type, 'encoder')
  if (anticlockwise[0].type === 'encoder') {
    assert.equal(anticlockwise[0].index, 1)
    assert.equal(anticlockwise[0].delta, -1)
  }
})

test('encodes MCU scribble labels and optional colour', () => {
  assert.deepEqual([...encodeMcuScribble(0, 'Kick')], [
    0xf0,
    0x00,
    0x00,
    0x66,
    0x14,
    0x12,
    0x00,
    0x4b,
    0x49,
    0x43,
    0x4b,
    0x20,
    0x20,
    0x20,
    0xf7,
  ])

  assert.equal(encodeMcuScribble(1, 'A very long channel').length, 15)
  assert.equal(encodeMcuScribble(1, 'x')[6], 7)

  const colors = encodeMcuScribbleColors([1, 2, 3, 4, 5, 6, 7, 0])
  assert.equal(colors.length, 15)
  assert.deepEqual([...colors.slice(0, 6)], [0xf0, 0, 0, 0x66, 0x15, 0x72])
})

test('buffers SysEx split across packets', () => {
  const decoder = new McuDecoder()
  const full = encodeMcuScribble(2, 'Vox')
  const first = decoder.push(full.slice(0, 5))
  assert.deepEqual(first, [])
  const second = decoder.push(full.slice(5))
  assert.equal(second.length, 1)
  assert.equal(second[0].type, 'sysex')
  if (second[0].type === 'sysex') {
    assert.deepEqual(second[0].bytes, [...full])
  }
})

test('maps fader touch notes, including the master fader', () => {
  const decoder = new McuDecoder()
  const touch = decoder.push(new Uint8Array([0x90, 0x68, 0x7f]))
  assert.deepEqual(touch[0], { type: 'touch', index: 0, touched: true })

  const master = decoder.push(new Uint8Array([0x90, 0x70, 0x7f]))
  assert.deepEqual(master[0], { type: 'touch', index: 8, touched: true })

  const release = decoder.push(new Uint8Array([0x80, 0x68, 0x00]))
  assert.deepEqual(release[0], { type: 'touch', index: 0, touched: false })
})

test('encodes button LEDs through the same note map', () => {
  assert.deepEqual([...encodeMcuButtonLed('mute', true, 2)], [0x90, 18, 0x7f])
  assert.deepEqual([...encodeMcuButtonLed('bank-right', false)], [0x90, 47, 0])
})
