import assert from 'node:assert/strict'
import test from 'node:test'
import { graphToDot } from '../packages/core/dot.ts'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'

test('DOT export includes nodes, edges and level labels', () => {
  const dot = graphToDot(buildGraph(demoSnapshot()), { values: true })

  assert.match(dot, /^digraph "mixer-maestro" \{/)
  assert.match(dot, /"ch:1" -> "bus:1"/)
  assert.match(dot, /label="-6.0 dB"/)
  assert.match(dot, /"bus:3" -> "fx:1".*style="dashed"/)
  assert.match(dot, /\}\n$/)
})

test('DOT export can omit values', () => {
  const dot = graphToDot(buildGraph(demoSnapshot()), { values: false })
  assert.doesNotMatch(dot, /dB/)
})

test('DOT export never emits infinite labels', () => {
  const dot = graphToDot(buildGraph(demoSnapshot()))
  assert.doesNotMatch(dot, /-∞/)
})
