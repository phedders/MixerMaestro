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
  input: { width: 132, height: 48 },
  channel: { width: 176, height: 58 },
  bus: { width: 154, height: 54 },
  matrix: { width: 150, height: 52 },
  main: { width: 146, height: 54 },
  fx: { width: 148, height: 50 },
  output: { width: 118, height: 48 },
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

export interface LayoutOptions {
  /** Horizontal breathing room between signal-flow columns. 1 = compact. */
  spread?: number
}

/**
 * Dagre orders nodes by its own crossing heuristic. For linked stereo pairs we
 * keep both halves consecutive inside their rank without changing the rank
 * spacing or the overall column extent.
 */
function keepStereoPairsAdjacent(nodes: LayoutNode[]): void {
  const PAIR_GAP = 8
  const BLOCK_GAP = 14

  const columns = new Map<number, LayoutNode[]>()
  for (const node of nodes) {
    const key = Math.round(node.x)
    columns.set(key, [...(columns.get(key) ?? []), node])
  }

  for (const column of columns.values()) {
    if (column.length < 2) continue
    const ordered = [...column].sort((a, b) => a.y - b.y)
    const groups = new Map<string, LayoutNode[]>()
    for (const node of ordered) {
      if (!node.stereoPair) continue
      groups.set(node.stereoPair, [...(groups.get(node.stereoPair) ?? []), node])
    }

    const blocks: {
      nodes: LayoutNode[]
      targetTop: number
      height: number
      gap: number
    }[] = []
    const placed = new Set<string>()
    for (const node of ordered) {
      if (!node.stereoPair) {
        blocks.push({
          nodes: [node],
          targetTop: node.y - node.height / 2,
          height: node.height,
          gap: 0,
        })
        continue
      }
      if (placed.has(node.stereoPair)) continue
      const members = (groups.get(node.stereoPair) ?? []).sort(
        (a, b) => a.y - b.y,
      )
      if (members.length < 2) {
        blocks.push({
          nodes: [node],
          targetTop: node.y - node.height / 2,
          height: node.height,
          gap: 0,
        })
        continue
      }
      placed.add(node.stereoPair)
      const height =
        members.reduce((total, member) => total + member.height, 0) +
        PAIR_GAP * (members.length - 1)
      const center =
        members.reduce((total, member) => total + member.y, 0) /
        members.length
      blocks.push({
        nodes: members,
        targetTop: center - height / 2,
        height,
        gap: PAIR_GAP,
      })
    }

    blocks.sort((a, b) => a.targetTop - b.targetTop)

    let cursor = -Infinity
    for (const block of blocks) {
      const top = Math.max(block.targetTop, cursor)
      let y = top
      for (const node of block.nodes) {
        node.y = y + node.height / 2
        y += node.height + block.gap
      }
      cursor = top + block.height + BLOCK_GAP
    }
  }
}

export function layoutGraph(
  nodes: FlowNode[],
  edges: FlowEdge[],
  options: LayoutOptions = {},
): GraphLayout {
  const spread = Number.isFinite(options.spread)
    ? Math.max(1, Math.min(2.5, options.spread ?? 1))
    : 1
  const graph = new graphlib.Graph()
  graph.setGraph({
    rankdir: 'LR',
    nodesep: 14,
    ranksep: 48 * spread,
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

  const laidOut: LayoutNode[] = nodes.map((node) => {
    const position = graph.node(node.id) as { x: number; y: number } | undefined
    const size = NODE_SIZES[node.section]
    return {
      ...node,
      x: position?.x ?? 0,
      y: position?.y ?? 0,
      width: size.width,
      height: size.height,
    }
  })

  keepStereoPairsAdjacent(laidOut)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const node of laidOut) {
    minX = Math.min(minX, node.x - node.width / 2)
    minY = Math.min(minY, node.y - node.height / 2)
    maxX = Math.max(maxX, node.x + node.width / 2)
    maxY = Math.max(maxY, node.y + node.height / 2)
  }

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
