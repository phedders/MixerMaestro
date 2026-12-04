import assert from 'node:assert/strict'
import test from 'node:test'
import type { OscArgument } from '../packages/core/osc.ts'
import { planAddresses } from '../packages/core/x32/plan.ts'
import { parseSnapshot } from '../packages/core/x32/parse.ts'

test('the snapshot plan asks for stereo link state', () => {
  const plan = new Set(planAddresses())
  assert.ok(plan.has('/config/chlink/1-2'))
  assert.ok(plan.has('/config/chlink/31-32'))
  assert.ok(plan.has('/config/buslink/1-2'))
  assert.ok(plan.has('/config/buslink/15-16'))
  assert.ok(plan.has('/config/mtxlink/1-2'))
  assert.ok(plan.has('/config/mtxlink/5-6'))
  assert.ok(plan.has('/config/auxlink/1-2'))
  assert.ok(plan.has('/config/auxlink/7-8'))
  assert.ok(plan.has('/auxin/01/mix/fader'))
  assert.ok(plan.has('/auxin/08/mix/16/on'))
  assert.ok(plan.has('/config/userrout/in/01'))
  assert.ok(plan.has('/config/userrout/in/32'))
  assert.ok(plan.has('/-stat/aes50/A'))
  assert.ok(plan.has('/-stat/aes50/B'))
  assert.ok(plan.has('/-stat/aes50/state'))
})

test('parses odd/even stereo links for channels, buses and matrices', () => {
  const raw = new Map<string, OscArgument[]>([
    ['/config/chlink/5-6', [1]],
    ['/config/buslink/3-4', [1]],
    ['/config/mtxlink/1-2', [1]],
  ])
  const snapshot = parseSnapshot(
    raw,
    { name: 'Test', model: 'X32', firmware: '4.06', port: 10023 },
    'live',
    Date.now(),
  )

  assert.equal(snapshot.channels[4].stereo, true)
  assert.equal(snapshot.channels[5].stereo, true)
  assert.equal(snapshot.channels[6].stereo, false)
  assert.equal(snapshot.buses[2].stereo, true)
  assert.equal(snapshot.buses[3].stereo, true)
  assert.equal(snapshot.matrices[0].stereo, true)
  assert.equal(snapshot.matrices[1].stereo, true)
  assert.equal(snapshot.matrices[2].stereo, false)
})
