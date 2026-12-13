import assert from 'node:assert/strict'
import test from 'node:test'
import { SurfaceLayout, validateMode } from '../apps/surfaces/server/layout.ts'
import { SurfaceModeManager } from '../apps/surfaces/server/manager.ts'
import {
  EXAMPLE_MODES,
  EXAMPLE_SYSTEM,
  EXAMPLE_UNITS,
  profilesForUnits,
} from '../apps/surfaces/server/defaults.ts'
import type { SurfaceModeConfig } from '../packages/core/surfaces.ts'

const profiles = profilesForUnits(EXAMPLE_UNITS)

function mode(id: string): SurfaceModeConfig {
  const found = EXAMPLE_MODES.find((candidate) => candidate.id === id)
  assert.ok(found, `missing mode ${id}`)
  return found
}

test('two extenders resolve as one 16-channel bank', () => {
  const layout = new SurfaceLayout(mode('16ch-dca'), profiles)
  const ext1 = layout.unitSlots('ext-1')
  const ext2 = layout.unitSlots('ext-2')

  assert.deepEqual(
    ext1.map((slot) => slot.target),
    Array.from({ length: 8 }, (_, index) => ({ kind: 'channel', id: index + 1 })),
  )
  assert.deepEqual(
    ext2.map((slot) => slot.target),
    Array.from({ length: 8 }, (_, index) => ({ kind: 'channel', id: index + 9 })),
  )
  assert.equal(ext1[0].addresses?.fader, '/ch/01/mix/fader')
  assert.equal(ext2[7].addresses?.name, '/ch/16/config/name')
  assert.equal(ext2[7].addresses?.meter?.index, 15)

  const xtouch = layout.unitSlots('xtouch')
  assert.equal(xtouch.length, 8)
  assert.equal(xtouch[0].target.kind, 'dca')
  assert.equal(xtouch[7].target.kind, 'dca')
  if (xtouch[3].target.kind === 'dca') assert.equal(xtouch[3].target.id, 4)

  assert.deepEqual(layout.masterTarget(), { kind: 'main', id: 'st' })
})

test('bank steps are per group and clamp or wrap', () => {
  const layout = new SurfaceLayout(mode('16ch-dca'), profiles)

  assert.equal(layout.step('channels', 1), true)
  assert.deepEqual(layout.groupState('channels'), {
    offset: 16,
    layer: 'channels',
  })
  assert.equal(
    (layout.unitSlots('ext-1')[0].target as { id: number }).id,
    17,
  )
  assert.equal(
    (layout.unitSlots('ext-2')[7].target as { id: number }).id,
    32,
  )

  // At the end already.
  assert.equal(layout.step('channels', 1), false)
  assert.equal(layout.step('channels', -1), true)
  assert.deepEqual(layout.groupState('channels'), {
    offset: 0,
    layer: 'channels',
  })

  // The DCA group is only 8 wide, so its bank does not move.
  assert.equal(layout.step('dca', 1), false)

  // The X-TOUCH DCA bank and extender bank are independent.
  layout.step('channels', 1)
  assert.equal(layout.groupState('dca')?.offset, 0)
  assert.equal(layout.groupState('channels')?.offset, 16)
})

test('layers change within a group without touching other groups', () => {
  const layout = new SurfaceLayout(mode('16ch-dca'), profiles)
  assert.equal(layout.setLayer('dca', 'buses'), true)
  assert.deepEqual(
    layout.unitSlots('xtouch').slice(0, 3).map((slot) => slot.target),
    [
      { kind: 'bus', id: 1 },
      { kind: 'bus', id: 2 },
      { kind: 'bus', id: 3 },
    ],
  )
  assert.equal(layout.groupState('channels')?.layer, 'channels')
})

test('layer.step cycles an ordered bank list', () => {
  const config = structuredClone(mode('16ch-dca'))
  config.groups.dca.layers = ['dcas', 'buses', 'channels']
  config.groups.dca.wrap = false
  const layout = new SurfaceLayout(config, profiles)

  assert.equal(
    layout.apply({ action: 'layer.step', group: 'dca', delta: 1 }).changed,
    true,
  )
  assert.equal(layout.groupState('dca')?.layer, 'buses')
  assert.equal(layout.unitSlots('xtouch')[0].target.kind, 'bus')

  layout.apply({ action: 'layer.step', group: 'dca', delta: 1 })
  assert.equal(layout.groupState('dca')?.layer, 'channels')
  assert.equal(layout.apply({ action: 'layer.step', group: 'dca', delta: 1 }).changed, false)

  layout.apply({ action: 'layer.step', group: 'dca', delta: -1 })
  assert.equal(layout.groupState('dca')?.layer, 'buses')
})

test('bindings target the group named in the mode', () => {
  const layout = new SurfaceLayout(mode('16ch-dca'), profiles)
  assert.deepEqual(layout.binding('xtouch', 'transport-forward'), {
    action: 'bank.step',
    group: 'channels',
    delta: 1,
  })
  assert.equal(
    layout.apply({
      action: 'bank.step',
      group: 'channels',
      delta: 1,
    }).changed,
    true,
  )
  assert.equal(layout.groupState('channels')?.offset, 16)

  const activation = layout.apply({
    action: 'mode.activate',
    mode: 'wide-24',
  })
  assert.equal(activation.activateMode, 'wide-24')
})

test('custom lists and independent monitor groups work', () => {
  const layout = new SurfaceLayout(mode('monitor-split'), profiles)
  assert.deepEqual(
    layout.unitSlots('ext-1').map((slot) => slot.target),
    [
      { kind: 'channel', id: 17 },
      { kind: 'channel', id: 18 },
      { kind: 'channel', id: 19 },
      { kind: 'channel', id: 20 },
      { kind: 'channel', id: 25 },
      { kind: 'channel', id: 26 },
      { kind: 'channel', id: 27 },
      { kind: 'channel', id: 28 },
    ],
  )

  assert.deepEqual(
    layout.unitSlots('ext-2').slice(0, 2).map((slot) => slot.target),
    [
      { kind: 'bus', id: 1 },
      { kind: 'bus', id: 2 },
    ],
  )

  layout.step('vocals', 1)
  assert.deepEqual(layout.groupState('vocals'), {
    offset: 4,
    layer: 'custom',
  })
  assert.deepEqual(
    layout.unitSlots('ext-1').slice(0, 2).map((slot) => slot.target),
    [
      { kind: 'channel', id: 25 },
      { kind: 'channel', id: 26 },
    ],
  )

  layout.step('monitors', 1)
  assert.equal(layout.groupState('monitors')?.offset, 8)
  assert.deepEqual(
    layout.unitSlots('ext-2')[0].target,
    { kind: 'bus', id: 9 },
  )
})

test('remembered offsets survive mode changes and are clamped', () => {
  const first = new SurfaceLayout(mode('16ch-dca'), profiles)
  first.step('channels', 1)
  assert.equal(first.groupState('channels')?.offset, 16)

  const width = new SurfaceLayout(mode('wide-24'), profiles, first.state())
  // Wide 24 has 32 channels and 24 slots, so the maximum useful offset is 8.
  assert.equal(width.groupState('channels')?.offset, 8)
  assert.deepEqual(
    width.unitSlots('xtouch').slice(0, 2).map((slot) => slot.target),
    [
      { kind: 'channel', id: 9 },
      { kind: 'channel', id: 10 },
    ],
  )
})

test('selection and selected-master target', () => {
  const layout = new SurfaceLayout(mode('monitor-split'), profiles)
  assert.equal(layout.masterTarget().kind, 'selected')

  const selected = layout.select('xtouch', 4)
  assert.deepEqual(selected, { kind: 'dca', id: 5 })
  assert.deepEqual(layout.masterTarget(), { kind: 'dca', id: 5 })

  layout.setMasterTarget({ kind: 'main', id: 'm' })
  assert.deepEqual(layout.masterTarget(), { kind: 'main', id: 'm' })
})

test('mode manager switches presets and preserves requested offsets', () => {
  const manager = new SurfaceModeManager(EXAMPLE_SYSTEM, profiles)
  assert.equal(manager.modeId, '16ch-dca')
  assert.equal(manager.modesList().length, 3)

  manager.action({ action: 'bank.step', group: 'channels', delta: 1 })
  assert.equal(manager.state().groups.channels.offset, 16)

  const wide = manager.action({ action: 'mode.activate', mode: 'wide-24' })
  assert.equal(wide.state.modeId, 'wide-24')
  assert.equal(wide.state.groups.channels.offset, 8)
  assert.equal(manager.modeId, 'wide-24')

  // Activating the current mode is a no-op.
  const same = manager.activate('wide-24')
  assert.deepEqual(same, wide.state)

  assert.throws(() => manager.activate('nope'), /unknown surface mode/)
})

test('mode validation catches overlapping units and unknown targets', () => {
  const broken: SurfaceModeConfig = {
    id: 'broken',
    name: 'Broken',
    groups: {
      a: { id: 'a', units: ['ext-1'], layer: 'channels' },
      b: { id: 'b', units: ['ext-1'], layer: 'buses' },
      empty: { id: 'empty', units: [], layer: 'channels' },
      custom: { id: 'custom', units: ['ext-2'], layer: 'custom' },
    },
    units: {
      'ext-1': { group: 'a' },
      ghost: { group: 'nope' },
      xtouch: { masterFader: { kind: 'main', id: 'st' } },
    },
    bindings: {
      'ghost.bank-left': { action: 'bank.step', group: 'a', delta: 1 },
      'ext-1.bank-left': { action: 'bank.step', group: 'a', delta: 1 },
      nope: { action: 'none' },
    },
  }

  const errors = validateMode(broken, profiles)
  assert.ok(errors.some((message) => message.includes('more than one')))
  assert.ok(errors.some((message) => message.includes('no units')))
  assert.ok(errors.some((message) => message.includes('custom layer')))
  assert.ok(errors.some((message) => message.includes('unknown group')))
  assert.ok(errors.some((message) => message.includes('unknown unit ghost')))
  assert.ok(errors.some((message) => message.includes('unit.control')))

  // The example modes themselves are valid.
  for (const example of EXAMPLE_MODES) {
    assert.deepEqual(validateMode(example, profiles), [], example.id)
  }
})
