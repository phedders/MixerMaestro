import { formatDb } from './level.ts'
import type { FlowEdge, FlowGraph, FlowNode, Section } from './types.ts'

const SECTION_COLORS: Record<Section, string> = {
  input: '#6b7b83',
  channel: '#4f8f2f',
  bus: '#2a8f9e',
  matrix: '#7a52c7',
  main: '#b57a12',
  fx: '#b84470',
  output: '#5b6b72',
}

function escapeDot(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}

function nodeLabel(node: FlowNode, values: boolean): string {
  const lines = [node.label, node.sublabel]
  if (values && node.db !== null) lines.push(formatDb(node.db) + ' dB')
  if (node.muted) lines.push('MUTED')
  if (node.dcas.length > 0) lines.push(`DCA ${node.dcas.join(', ')}`)
  return lines.join('\\n')
}

function edgeLabel(edge: FlowEdge, values: boolean): string {
  if (!values) return ''
  if (edge.kind === 'insert') return 'insert'
  return `${formatDb(edge.db)} dB`
}

/**
 * Graphviz DOT export for documentation. Uses a light palette so the result
 * prints cleanly, independent of the app's dark UI.
 */
export function graphToDot(
  graph: FlowGraph,
  options: { values?: boolean; title?: string } = {},
): string {
  const values = options.values ?? true
  const title = options.title ?? `${graph.console.name || 'X32'} signal flow`
  const lines: string[] = []

  lines.push(`digraph "mixer-maestro" {`)
  lines.push('  graph [')
  lines.push('    rankdir="LR",')
  lines.push('    bgcolor="white",')
  lines.push('    pad="0.3",')
  lines.push('    nodesep="0.28",')
  lines.push('    ranksep="0.55",')
  lines.push('    fontname="Helvetica",')
  lines.push('    fontcolor="#111827",')
  lines.push(`    label="${escapeDot(title)}"`)
  lines.push('  ];')
  lines.push('  node [')
  lines.push('    shape="box",')
  lines.push('    style="rounded,filled",')
  lines.push('    fillcolor="white",')
  lines.push('    fontname="Helvetica",')
  lines.push('    fontsize="10",')
  lines.push('    fontcolor="#111827",')
  lines.push('    margin="0.14,0.08"')
  lines.push('  ];')
  lines.push('  edge [')
  lines.push('    color="#94a3b8",')
  lines.push('    fontname="Helvetica",')
  lines.push('    fontsize="8",')
  lines.push('    fontcolor="#475569",')
  lines.push('    arrowsize="0.65"')
  lines.push('  ];')
  lines.push('')

  for (const node of graph.nodes) {
    lines.push(
      `  "${escapeDot(node.id)}" [label="${nodeLabel(node, values)}", color="${SECTION_COLORS[node.section]}"];`,
    )
  }

  lines.push('')

  for (const edge of graph.edges) {
    const label = edgeLabel(edge, values)
    const attributes = [
      label ? `label="${escapeDot(label)}"` : '',
      edge.kind === 'insert' ? 'style="dashed"' : '',
      edge.kind === 'output' ? 'penwidth="0.8"' : 'penwidth="1.2"',
    ].filter(Boolean)

    lines.push(
      `  "${escapeDot(edge.from)}" -> "${escapeDot(edge.to)}"${
        attributes.length ? ` [${attributes.join(', ')}]` : ''
      };`,
    )
  }

  lines.push('}')
  return `${lines.join('\n')}\n`
}
