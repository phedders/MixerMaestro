import assert from 'node:assert/strict'
import test from 'node:test'
import type { FlowNode } from '../packages/core/types.ts'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import { layoutGraph } from '../apps/flows/src/lib/layout.ts'

function bus(id: string, stereoPair?: string): FlowNode {
  return {
    id,
    label: id,
    sublabel: id,
    section: 'bus',
    db: 0,
    muted: false,
    badges: [],
    dcas: [],
    stereoPair,
  }
}

test('layout spread increases horizontal separation', () => {
  const graph = buildGraph(demoSnapshot())
  const base = layoutGraph(graph.nodes, graph.edges, { spread: 1 })
  const wide = layoutGraph(graph.nodes, graph.edges, { spread: 2 })

  assert.ok(wide.width > base.width + 100)
  assert.ok(wide.width > base.width * 1.2)
})

test('layout keeps linked stereo nodes next to each other', () => {
  const nodes = [bus('bus:1', 'bus:1-2'), bus('bus:2'), bus('bus:3', 'bus:1-2')]
  const layout = layoutGraph(nodes, [])
  const ordered = [...layout.nodes].sort((a, b) => a.y - b.y)
  const ids = ordered.map((node) => node.id)

  const first = ids.indexOf('bus:1')
  const second = ids.indexOf('bus:3')
  assert.equal(Math.abs(first - second), 1)
  assert.ok(ordered[first].y !== ordered[second].y)
})
