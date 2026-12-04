import assert from 'node:assert/strict'
import test from 'node:test'
import type { EdgeKind, Section } from '../packages/core/types.ts'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import { filterGraph } from '../apps/flows/src/lib/filters.ts'

const SECTIONS: Section[] = [
  'input',
  'channel',
  'bus',
  'matrix',
  'main',
  'fx',
  'output',
]

const EDGE_KINDS: EdgeKind[] = [
  'source',
  'send',
  'main',
  'matrix',
  'insert',
  'output',
]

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

test('stereo-linked strips share a pair marker', () => {
  const graph = buildGraph(demoSnapshot())
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))

  assert.equal(byId.get('ch:5')?.stereoPair, 'ch:5-6')
  assert.equal(byId.get('ch:6')?.stereoPair, 'ch:5-6')
  assert.equal(byId.get('bus:1')?.stereoPair, 'bus:1-2')
  assert.equal(byId.get('bus:2')?.stereoPair, 'bus:1-2')
  assert.equal(byId.get('mtx:1')?.stereoPair, 'mtx:1-2')
  assert.equal(byId.get('mtx:2')?.stereoPair, 'mtx:1-2')
})

test('every displayed edge has a finite level', () => {
  const graph = buildGraph(demoSnapshot())
  assert.ok(graph.edges.length > 0)
  for (const edge of graph.edges) {
    assert.ok(edge.db !== null, `${edge.id} is silent`)
  }
})

test('silent sends are kept in the snapshot graph but hidden by default', () => {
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

  const silentSend = graph.edges.find(
    (edge) => edge.from === 'ch:1' && edge.to === 'bus:2',
  )
  assert.ok(silentSend)
  assert.equal(silentSend.db, null)
  assert.ok(
    !graph.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:3'),
    'off sends are still not routes',
  )

  const hidden = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: false,
    showMuted: true,
  })
  assert.ok(
    !hidden.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:2'),
  )
  assert.ok(
    !hidden.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'main:st'),
  )

  const shown = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: true,
    showMuted: true,
  })
  assert.ok(
    shown.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'bus:2'),
  )
  assert.ok(
    shown.edges.some((edge) => edge.from === 'ch:1' && edge.to === 'main:st'),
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

test('main view can be switched to LCR and follows the desk by default', () => {
  const snapshot = demoSnapshot()
  snapshot.channels[0].mainSt = true
  snapshot.channels[0].pan = -100

  const lcr = buildGraph(snapshot, [], { mainView: 'lcr' })
  assert.equal(lcr.mainView.lcr, true)
  assert.equal(lcr.mainView.mode, 'lcr')
  assert.ok(lcr.nodes.some((node) => node.id === 'main:l'))
  assert.ok(lcr.nodes.some((node) => node.id === 'main:c'))
  assert.ok(lcr.nodes.some((node) => node.id === 'main:r'))
  assert.ok(!lcr.nodes.some((node) => node.id === 'main:st'))

  const hardLeft = lcr.edges.filter(
    (edge) => edge.from === 'ch:1' && edge.kind === 'main',
  )
  const byTarget = new Map(hardLeft.map((edge) => [edge.to, edge]))
  assert.ok(Math.abs((byTarget.get('main:l')?.db ?? -99) - -3) < 1e-6)
  assert.equal(byTarget.get('main:c')?.db, null)
  assert.equal(byTarget.get('main:r')?.db, null)

  const lrm = buildGraph(snapshot, [], { mainView: 'lrm' })
  assert.equal(lrm.mainView.lcr, false)
  assert.ok(lrm.nodes.some((node) => node.id === 'main:st'))
  assert.ok(!lrm.nodes.some((node) => node.id === 'main:l'))

  snapshot.console.monoMode = 'LCR'
  const auto = buildGraph(snapshot)
  assert.equal(auto.mainView.lcr, true)
  assert.equal(auto.mainView.deskMode, 'LCR')
})

test('LCR output routing maps Main L/R/C to separate nodes', () => {
  const graph = buildGraph(demoSnapshot(), [], { mainView: 'lcr' })
  assert.ok(
    graph.edges.some((edge) => edge.from === 'main:l' && edge.to === 'out:1'),
  )
  assert.ok(
    graph.edges.some((edge) => edge.from === 'main:r' && edge.to === 'out:2'),
  )
  assert.ok(!graph.edges.some((edge) => edge.from === 'main:st'))
})
