import type { EdgeKind, FlowEdge, FlowGraph, FlowNode, Section } from '../../../../packages/core/types.ts'

export interface Filters {
  sections: Section[]
  kinds: EdgeKind[]
  focusId: string | null
  chainId: string | null
  showSilent: boolean
  showMuted: boolean
  activeOnly: boolean
  activeIds: Set<string>
}

/** The selected node plus every node directly connected by one edge. */
export function linkedNodeIds(
  edges: FlowEdge[],
  root: string,
  nodes: FlowNode[] = [],
): Set<string> {
  const ids = new Set<string>([root])
  for (const edge of edges) {
    if (edge.from === root) ids.add(edge.to)
    if (edge.to === root) ids.add(edge.from)
  }

  const rootNode = nodes.find((node) => node.id === root)
  if (rootNode?.stereoPair) {
    for (const node of nodes) {
      if (node.stereoPair === rootNode.stereoPair) ids.add(node.id)
    }
  }
  return ids
}

/**
 * All strips on any path through `root`: everything upstream that feeds it
 * plus everything downstream that it affects.
 */
export function chainNodeIds(edges: FlowEdge[], root: string): Set<string> {
  const forward = new Map<string, string[]>()
  const backward = new Map<string, string[]>()

  for (const edge of edges) {
    forward.set(edge.from, [...(forward.get(edge.from) ?? []), edge.to])
    backward.set(edge.to, [...(backward.get(edge.to) ?? []), edge.from])
  }

  const walk = (adjacency: Map<string, string[]>): Set<string> => {
    const seen = new Set<string>([root])
    const stack = [root]
    while (stack.length > 0) {
      const current = stack.pop()
      if (!current) continue
      for (const next of adjacency.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
      }
    }
    return seen
  }

  const downstream = walk(forward)
  const upstream = walk(backward)
  return new Set([...downstream, ...upstream])
}

function withStereoPartners(
  nodes: FlowNode[],
  ids: Set<string>,
): Set<string> {
  const pairs = new Set<string>()
  for (const node of nodes) {
    if (node.stereoPair && ids.has(node.id)) pairs.add(node.stereoPair)
  }
  if (pairs.size > 0) {
    for (const node of nodes) {
      if (node.stereoPair && pairs.has(node.stereoPair)) ids.add(node.id)
    }
  }
  return ids
}

export function filterGraph(
  graph: FlowGraph,
  filters: Filters,
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  let nodes = graph.nodes
  let edges = graph.edges
  let forced = new Set<string>()

  if (filters.chainId) {
    const chain = withStereoPartners(
      graph.nodes,
      chainNodeIds(edges, filters.chainId),
    )
    forced = chain
    nodes = nodes.filter((node) => chain.has(node.id))
    edges = edges.filter(
      (edge) => chain.has(edge.from) && chain.has(edge.to),
    )
  } else if (filters.focusId) {
    const focus = filters.focusId
    const ids = withStereoPartners(graph.nodes, new Set([focus]))
    for (const edge of edges) {
      if (edge.from === focus) ids.add(edge.to)
      if (edge.to === focus) ids.add(edge.from)
    }
    forced = ids
    nodes = nodes.filter((node) => ids.has(node.id))
    edges = edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to))
  }

  if (!filters.showSilent) {
    edges = edges.filter((edge) => edge.db !== null)
  }

  if (!filters.showMuted) {
    const muted = new Set(
      nodes.filter((node) => node.muted).map((node) => node.id),
    )
    edges = edges.filter((edge) => !muted.has(edge.from))
  }

  const sections = new Set(filters.sections)
  nodes = nodes.filter((node) => sections.has(node.section))

  const nodeIds = new Set(nodes.map((node) => node.id))
  const kinds = new Set(filters.kinds)
  edges = edges.filter(
    (edge) => kinds.has(edge.kind) && nodeIds.has(edge.from) && nodeIds.has(edge.to),
  )

  if (filters.activeOnly) {
    edges = edges.filter((edge) => {
      const anchor =
        edge.kind === 'source' ||
        edge.kind === 'insert' ||
        edge.kind === 'output'
          ? edge.to
          : edge.from
      return filters.activeIds.has(anchor)
    })

    const keep = new Set(filters.activeIds)
    for (const edge of edges) {
      keep.add(edge.from)
      keep.add(edge.to)
    }
    nodes = nodes.filter((node) => keep.has(node.id))
  }

  const connected = new Set<string>()
  for (const edge of edges) {
    connected.add(edge.from)
    connected.add(edge.to)
  }

  nodes = nodes.filter(
    (node) => connected.has(node.id) || forced.has(node.id),
  )

  return { nodes, edges }
}

export function countBySection(graph: FlowGraph): Record<Section, number> {
  const counts: Record<Section, number> = {
    input: 0,
    channel: 0,
    bus: 0,
    matrix: 0,
    main: 0,
    fx: 0,
    output: 0,
  }
  for (const node of graph.nodes) counts[node.section] += 1
  return counts
}

export function countByKind(graph: FlowGraph): Record<EdgeKind, number> {
  const counts: Record<EdgeKind, number> = {
    source: 0,
    send: 0,
    main: 0,
    matrix: 0,
    insert: 0,
    output: 0,
  }
  for (const edge of graph.edges) counts[edge.kind] += 1
  return counts
}
