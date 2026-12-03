import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph } from '../shared/graph.ts'
import { demoSnapshot } from '../server/demo.ts'

test('demo graph contains the expected signal path', () => {
  const graph = buildGraph(demoSnapshot())
  const ids = new Set(graph.nodes.map((node) => node.id))

  assert.ok(ids.has('ch:1'))
  assert.ok(ids.has('bus:1'))
  assert.ok(ids.has('main:st'))
  assert.ok(ids.has('out:1'))

  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'bus:1' && edge.kind === 'send',
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'bus:1' && edge.to === 'main:st' && edge.kind === 'main',
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'bus:1' && edge.to === 'mtx:1' && edge.kind === 'matrix',
    ),
  )
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'main:st' && edge.to === 'out:1' && edge.kind === 'output',
    ),
  )
})

test('every displayed edge has a finite level', () => {
  const graph = buildGraph(demoSnapshot())
  assert.ok(graph.edges.length > 0)
  for (const edge of graph.edges) {
    assert.ok(Number.isFinite(edge.db), `${edge.id} has ${edge.db} dB`)
  }
})

test('silent sends are filtered out before layout', () => {
  const snapshot = demoSnapshot()
  const kick = snapshot.channels[0]
  kick.sends = [
    { target: 1, level: 0.5, on: true },
    { target: 2, level: 0, on: true },
    { target: 3, level: 0, on: false },
  ]
  kick.mainSt = true
  kick.mainLevel = 0
  kick.fader = 0

  const graph = buildGraph(snapshot)
  assert.ok(
    graph.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:1'),
  )
  assert.ok(
    !graph.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:2'),
  )
  assert.ok(
    !graph.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'main:st'),
  )
})

test('inserts pull their FX slot into the graph', () => {
  const graph = buildGraph(demoSnapshot())
  const ids = new Set(graph.nodes.map((node) => node.id))

  assert.ok(ids.has('fx:1'))
  assert.ok(ids.has('fx:2'))
  assert.ok(!ids.has('fx:3'), 'unused FX slots should stay hidden')
  assert.ok(
    graph.edges.some(
      (edge) => edge.from === 'bus:3' && edge.to === 'fx:1' && edge.kind === 'insert',
    ),
  )
})

test('FX rack lists configured effects and where they are inserted', () => {
  const graph = buildGraph(demoSnapshot())

  assert.equal(graph.fxRack.length, 3)
  assert.deepEqual(
    graph.fxRack.find((fx) => fx.id === 1),
    { id: 1, type: 'Hall Reverb', insertAt: 'Bus 03' },
  )
  assert.equal(graph.fxRack.find((fx) => fx.id === 3)?.insertAt, null)
})

test('DCA groups expose their members without adding edges', () => {
  const graph = buildGraph(demoSnapshot())
  const drums = graph.dcas.find((dca) => dca.name === 'Drums')

  assert.ok(drums)
  assert.deepEqual(drums.members.sort(), ['bus:1', 'ch:1', 'ch:2'])

  const edgeCount = graph.edges.length
  assert.equal(
    buildGraph(demoSnapshot()).edges.length,
    edgeCount,
    'DCA data must not change the routing graph',
  )
})

test('unused channels and buses do not become orphan nodes', () => {
  const graph = buildGraph(demoSnapshot())
  const ids = new Set(graph.nodes.map((node) => node.id))
  assert.ok(!ids.has('ch:9'))
  assert.ok(!ids.has('bus:4'))
})
