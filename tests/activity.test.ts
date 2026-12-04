import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import { updateActivity } from '../packages/core/x32/activity.ts'
import { createMeterState } from '../packages/core/x32/meters.ts'

test('activity records every object that has signal', () => {
  const graph = buildGraph(demoSnapshot())
  const meters = createMeterState()
  meters.channels[0] = 0.1
  meters.aux[0] = 0.1
  meters.buses[0] = 0.1
  meters.mainL = 0.1
  meters.mainR = 0.1
  meters.mainSt = 0.1
  meters.outputs[0] = 0.1

  const activity = new Map<string, number>()
  updateActivity(graph, meters, activity, 1000)

  for (const id of [
    'ch:1',
    'in:local:1',
    'auxin:1',
    'bus:1',
    'main:st',
    'out:1',
  ]) {
    assert.equal(activity.get(id), 1000, `${id} should be active`)
  }
  assert.equal(activity.get('ch:2'), undefined)
  assert.equal(activity.get('bus:2'), undefined)
})

test('quiet and below-threshold levels do not count as sound', () => {
  const graph = buildGraph(demoSnapshot())
  const meters = createMeterState()
  meters.channels[0] = 0.000001

  const activity = new Map<string, number>()
  updateActivity(graph, meters, activity, 1000)
  assert.equal(activity.size, 0)
})

test('stale and removed nodes are pruned', () => {
  const graph = buildGraph(demoSnapshot())
  const meters = createMeterState()
  meters.channels[0] = 0.1

  const activity = new Map<string, number>([['gone', 500]])
  updateActivity(graph, meters, activity, 1000)
  assert.equal(activity.get('ch:1'), 1000)
  assert.equal(activity.has('gone'), false)

  const quiet = createMeterState()
  updateActivity(graph, quiet, activity, 1000 + 6 * 60 * 1000)
  assert.equal(activity.size, 0)
})

test('LCR main nodes track their own meters', () => {
  const graph = buildGraph(demoSnapshot(), [], { mainView: 'lcr' })
  const meters = createMeterState()
  meters.mainL = 0.2
  meters.mainR = 0.2
  meters.mainM = 0.2

  const activity = new Map<string, number>()
  updateActivity(graph, meters, activity, 1000)

  assert.equal(activity.get('main:l'), 1000)
  assert.equal(activity.get('main:r'), 1000)
  assert.equal(activity.get('main:c'), 1000)
  assert.equal(activity.has('main:st'), false)
})
