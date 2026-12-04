import type { FlowGraph } from '../types.ts'
import type { MeterState } from './meters.ts'

/** -50 dBFS; low enough to catch quiet material, high enough to ignore noise. */
const ACTIVE_THRESHOLD = 10 ** (-50 / 20)
const HISTORY_MS = 5 * 60 * 1000

/**
 * Record which graph nodes have carried sound. The UI decides how far back to
 * look (default 10 s); this keeps a five-minute history per session.
 */
export function updateActivity(
  graph: FlowGraph,
  meters: MeterState,
  activity: Map<string, number>,
  now = Date.now(),
): void {
  const levels = new Map<string, number>()

  meters.channels.forEach((value, index) =>
    levels.set(`ch:${index + 1}`, value),
  )
  meters.aux.forEach((value, index) =>
    levels.set(`auxin:${index + 1}`, value),
  )
  meters.buses.forEach((value, index) =>
    levels.set(`bus:${index + 1}`, value),
  )
  meters.matrices.forEach((value, index) =>
    levels.set(`mtx:${index + 1}`, value),
  )
  levels.set('main:st', meters.mainSt)
  levels.set('main:m', meters.mainM)
  levels.set('main:l', meters.mainL)
  levels.set('main:r', meters.mainR)
  levels.set('main:c', meters.mainM)
  meters.outputs.forEach((value, index) =>
    levels.set(`out:${index + 1}`, value),
  )
  meters.fx.forEach((value, index) =>
    levels.set(`fx:${index + 1}`, value),
  )

  for (const edge of graph.edges) {
    if (edge.kind !== 'source') continue
    const channelLevel = levels.get(edge.to) ?? 0
    const inputLevel = levels.get(edge.from) ?? 0
    if (channelLevel > inputLevel) levels.set(edge.from, channelLevel)
  }

  for (const node of graph.nodes) {
    const level = levels.get(node.id) ?? 0
    if (level >= ACTIVE_THRESHOLD) activity.set(node.id, now)
  }

  const graphNodes = new Set(graph.nodes.map((node) => node.id))
  for (const [id, lastActive] of activity) {
    if (!graphNodes.has(id) || now - lastActive > HISTORY_MS) {
      activity.delete(id)
    }
  }
}
