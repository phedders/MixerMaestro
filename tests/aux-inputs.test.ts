import assert from 'node:assert/strict'
import test from 'node:test'
import type { OscArgument } from '../packages/core/osc.ts'
import { buildGraph, withoutSilentRoutes } from '../packages/core/graph.ts'
import { parseSnapshot } from '../packages/core/x32/parse.ts'
import { parseScene } from '../packages/core/x32/scene.ts'

function raw(extra: Array<[string, OscArgument[]]> = []) {
  return new Map<string, OscArgument[]>([
    ['/auxin/01/config/name', ['Chromecast']],
    ['/auxin/01/config/color', ['CY']],
    ['/auxin/01/mix/fader', [0.74]],
    ['/auxin/01/mix/on', [1]],
    ['/auxin/01/mix/st', [1]],
    ['/auxin/01/mix/mono', [0]],
    ['/auxin/01/mix/mlevel', [0]],
    ['/auxin/01/mix/pan', [0]],
    ['/auxin/01/mix/01/on', [1]],
    ['/auxin/01/mix/01/level', [0.5]],
    ...extra,
  ])
}

test('aux inputs are parsed as their own strips', () => {
  const snapshot = parseSnapshot(
    raw(),
    { name: 'Test', model: 'X32', firmware: '4.13', port: 10023 },
    'live',
    Date.now(),
  )

  const aux = snapshot.auxInputs[0]
  assert.equal(aux.name, 'Chromecast')
  assert.equal(aux.fader, 0.74)
  assert.equal(aux.on, true)
  assert.equal(aux.mainSt, true)
  assert.equal(aux.sends[0].target, 1)
  assert.equal(aux.sends[0].level, 0.5)
})

test('aux inputs appear in the flow graph with their sends and main route', () => {
  const snapshot = parseSnapshot(
    raw(),
    { name: 'Test', model: 'X32', firmware: '4.13', port: 10023 },
    'live',
    Date.now(),
  )
  const graph = buildGraph(snapshot)
  const node = graph.nodes.find((item) => item.id === 'auxin:1')

  assert.equal(node?.label, 'Chromecast')
  assert.equal(node?.sublabel, 'Aux input')
  assert.equal(node?.section, 'input')
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'auxin:1' && edge.to === 'bus:1',
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'auxin:1' && edge.to === 'main:st',
    ),
  )
  assert.ok(
    withoutSilentRoutes(graph).nodes.some((item) => item.id === 'auxin:1'),
  )
})

test('scene files import aux input strips', () => {
  const scene = [
    '#4.0# "Aux test" "" %000000000 1',
    '/auxin/01/config "Chromecast" 1 CY',
    '/auxin/01/mix ON 0.0 ON +0 OFF -oo',
    '/auxin/01/mix/01 ON -3.0',
  ].join('\n')
  const { snapshot } = parseScene(scene)
  const aux = snapshot.auxInputs[0]

  assert.equal(aux.name, 'Chromecast')
  assert.equal(aux.on, true)
  assert.equal(aux.sends[0].on, true)
})
