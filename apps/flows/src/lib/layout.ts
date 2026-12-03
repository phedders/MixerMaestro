import { graphlib, layout } from 'dagre'
import type { EdgeKind, FlowEdge, FlowNode, Section } from '../../../../packages/core/types.ts'

export const SECTIONS: Section[] = [
  'input',
  'channel',
  'bus',
  'matrix',
  'main',
  'fx',
  'output',
]

export const SECTION_LABELS: Record<Section, string> = {
  input: 'Inputs',
  channel: 'Channels',
  bus: 'Buses',
  matrix: 'Matrices',
  main: 'Main',
  fx: 'FX',
  output: 'Outputs',
}

export const EDGE_KINDS: EdgeKind[] = [
  'source',
  'send',
  'main',
  'matrix',
  'insert',
  'output',
]

export const EDGE_LABELS: Record<EdgeKind, string> = {
  source: 'Input feeds',
  send: 'Bus sends',
  main: 'Main sends',
  matrix: 'Matrix sends',
  insert: 'Inserts',
  output: 'Output routes',
}

export const SECTION_COLORS: Record<Section, string> = {
  input: '#6b7b83',
  channel: '#9bdb4d',
  bus: '#57c7d4',
  matrix: '#b08cf0',
  main: '#f2b544',
  fx: '#f06c9b',
  output: '#8c9ca3',
}

const NODE_SIZES: Record<Section, { width: number; height: number }> = {
  input: { width: 126, height: 42 },
  channel: { width: 176, height: 58 },
  bus: { width: 154, height: 54 },
  matrix: { width: 150, height: 52 },
  main: { width: 146, height: 54 },
  fx: { width: 148, height: 50 },
  output: { width: 112, height: 42 },
}

/** Fixed left-to-right layers, also used to force dagre's rank spacing. */
const SECTION_TIER: Record<Section, number> = {
  input: 0,
  channel: 1,
  bus: 2,
  fx: 3,
  main: 3,
  matrix: 4,
  output: 5,
}

export interface LayoutNode extends FlowNode {
  x: number
  y: number
  width: number
  height: number
}

export interface GraphLayout {
  nodes: LayoutNode[]
  byId: Map<string, LayoutNode>
  minX: number
  minY: number
  width: number
  height: number
}

export function layoutGraph(nodes: FlowNode[], edges: FlowEdge[]): GraphLayout {
  const graph = new graphlib.Graph()
  graph.setGraph({
    rankdir: 'LR',
    nodesep: 14,
    ranksep: 48,
    marginx: 36,
    marginy: 36,
    ranker: 'network-simplex',
  })
  graph.setDefaultEdgeLabel(() => ({}))

  const sectionById = new Map(nodes.map((node) => [node.id, node.section]))

  for (const node of nodes) {
    const size = NODE_SIZES[node.section]
    graph.setNode(node.id, { width: size.width, height: size.height })
  }

  for (const edge of edges) {
    if (graph.hasNode(edge.from) && graph.hasNode(edge.to)) {
      const fromTier = SECTION_TIER[sectionById.get(edge.from) ?? 'output']
      const toTier = SECTION_TIER[sectionById.get(edge.to) ?? 'output']
      graph.setEdge(edge.from, edge.to, {
        minlen: Math.max(1, toTier - fromTier),
      })
    }
  }

  layout(graph)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const laidOut: LayoutNode[] = nodes.map((node) => {
    const position = graph.node(node.id) as { x: number; y: number } | undefined
    const size = NODE_SIZES[node.section]
    const x = position?.x ?? 0
    const y = position?.y ?? 0
    minX = Math.min(minX, x - size.width / 2)
    minY = Math.min(minY, y - size.height / 2)
    maxX = Math.max(maxX, x + size.width / 2)
    maxY = Math.max(maxY, y + size.height / 2)

    return {
      ...node,
      x,
      y,
      width: size.width,
      height: size.height,
    }
  })

  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 800
    maxY = 400
  }

  return {
    nodes: laidOut,
    byId: new Map(laidOut.map((node) => [node.id, node])),
    minX,
    minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  }
}
