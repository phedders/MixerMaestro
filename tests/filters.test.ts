import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import { chainNodeIds, filterGraph, linkedNodeIds } from '../apps/flows/src/lib/filters.ts'
import { withoutMutedRoutes } from '../packages/core/graph.ts'
import type { EdgeKind, Section } from '../packages/core/types.ts'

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

const graph = buildGraph(demoSnapshot())

test('a bus chain includes everything that feeds and follows it', () => {
  const chain = chainNodeIds(graph.edges, 'bus:1')

  for (const id of ['ch:1', 'ch:2', 'in:local:1', 'bus:1', 'main:st', 'mtx:1', 'out:1']) {
    assert.ok(chain.has(id), `${id} should be in the bus 1 chain`)
  }

  for (const id of ['ch:3', 'bus:2', 'bus:3', 'in:local:3']) {
    assert.ok(!chain.has(id), `${id} should not be in the bus 1 chain`)
  }
})

test('direct links are one hop in both directions', () => {
  const linked = linkedNodeIds(graph.edges, 'bus:1')

  for (const id of ['ch:1', 'ch:2', 'main:st', 'mtx:1', 'fx:2', 'out:3']) {
    assert.ok(linked.has(id), `${id} is directly linked to bus 1`)
  }
  assert.ok(!linked.has('out:1'), 'out 1 is reached through main, not directly')
  assert.ok(!linked.has('ch:3'))
  assert.ok(!linked.has('in:local:1'))
})

test('direct links include the stereo partner of the selected node', () => {
  const linked = linkedNodeIds(graph.edges, 'bus:1', graph.nodes)
  assert.ok(linked.has('bus:2'))
})

test('a channel chain does not pull in sibling channels on the same bus', () => {
  const chain = chainNodeIds(graph.edges, 'ch:1')

  assert.ok(chain.has('in:local:1'))
  assert.ok(chain.has('bus:1'))
  assert.ok(chain.has('main:st'))
  assert.ok(chain.has('out:1'))
  assert.ok(!chain.has('ch:2'))
  assert.ok(!chain.has('in:local:2'))
})

test('an output chain walks all the way back to inputs', () => {
  const chain = chainNodeIds(graph.edges, 'out:1')

  assert.ok(chain.has('main:st'))
  assert.ok(chain.has('bus:1'))
  assert.ok(chain.has('bus:3'))
  assert.ok(chain.has('ch:1'))
  assert.ok(chain.has('ch:7'))
  assert.ok(chain.has('in:local:1'))
})

test('filterGraph keeps only the chain and still respects section filters', () => {
  const all = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: 'ch:1',
  })

  assert.ok(all.nodes.every((node) => node.id !== 'ch:3'))
  assert.ok(all.nodes.some((node) => node.id === 'ch:1'))

  const noInputs = filterGraph(graph, {
    sections: SECTIONS.filter((section) => section !== 'input'),
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: 'ch:1',
  })

  assert.ok(noInputs.nodes.every((node) => node.section !== 'input'))
  assert.ok(noInputs.nodes.some((node) => node.id === 'ch:1'))
})

test('focus keeps both halves of a stereo pair visible', () => {
  const focused = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: 'bus:1',
    chainId: null,
  })
  const ids = new Set(focused.nodes.map((node) => node.id))

  assert.ok(ids.has('bus:1'))
  assert.ok(ids.has('bus:2'), 'bus 2 is the stereo partner of bus 1')
})

test('muted routes can be hidden without losing the muted strip', () => {
  const snapshot = demoSnapshot()
  snapshot.channels[0].on = false
  const mutedGraph = buildGraph(snapshot)

  const noMuted = filterGraph(mutedGraph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: true,
    showMuted: false,
  })

  assert.ok(
    !noMuted.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'bus:1',
    ),
  )
  assert.ok(noMuted.nodes.some((node) => node.id === 'ch:1'))

  const withMuted = filterGraph(mutedGraph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: true,
    showMuted: true,
  })
  assert.ok(
    withMuted.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'bus:1',
    ),
  )

  const pruned = withoutMutedRoutes(mutedGraph)
  assert.ok(
    !pruned.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'bus:1',
    ),
  )
})

test('focus and chain remain separate modes', () => {
  const focused = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: 'bus:1',
    chainId: null,
  })

  const ids = new Set(focused.nodes.map((node) => node.id))
  assert.ok(ids.has('ch:1'))
  assert.ok(ids.has('main:st'))
  assert.ok(!ids.has('out:1'), 'focus only keeps direct neighbours')
})

test('active flows keep only objects and routes with recent signal', () => {
  const activeIds = new Set([
    'in:local:1',
    'ch:1',
    'bus:1',
    'main:st',
    'out:1',
  ])

  const visible = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: true,
    showMuted: true,
    activeOnly: true,
    activeIds,
  })

  const ids = new Set(visible.nodes.map((node) => node.id))
  assert.ok(ids.has('ch:1'))
  assert.ok(ids.has('bus:1'))
  assert.ok(ids.has('main:st'))
  assert.ok(ids.has('out:1'))
  assert.ok(!ids.has('ch:2'))
  assert.ok(!ids.has('bus:2'))
  assert.ok(
    visible.edges.some(
      (edge) => edge.from === 'ch:1' && edge.to === 'bus:1',
    ),
  )
  assert.ok(
    !visible.edges.some(
      (edge) => edge.from === 'ch:2' && edge.to === 'bus:1',
    ),
  )
})

test('active flows with no activity leave an empty graph', () => {
  const visible = filterGraph(graph, {
    sections: SECTIONS,
    kinds: EDGE_KINDS,
    focusId: null,
    chainId: null,
    showSilent: true,
    showMuted: true,
    activeOnly: true,
    activeIds: new Set(),
  })

  assert.equal(visible.nodes.length, 0)
  assert.equal(visible.edges.length, 0)
})
