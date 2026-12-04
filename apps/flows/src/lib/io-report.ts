import type { FlowGraph } from '../../../../packages/core/types.ts'
import {
  INPUT_BANKS,
  OUTPUT_BANKS,
  channelPlaceholder,
  ioDoneKey,
  ioUsage,
  unitsFor,
  type IoConfig,
  type IoKind,
} from './io.ts'

export interface IoReportRow {
  key: string
  physical: string
  bank: string
  unit: string
  channel: number
  name: string
  usage: string[]
  done: boolean
}

export interface IoReport {
  title: string
  desk: string
  generatedAt: Date
  inputs: IoReportRow[]
  outputs: IoReportRow[]
  doneCount: number
  totalCount: number
}

export function buildIoReport(
  config: IoConfig,
  graph: FlowGraph | null,
): IoReport {
  const usage = graph ? ioUsage(graph) : new Map<string, string[]>()

  const rows = (kind: IoKind): IoReportRow[] => {
    const defs = kind === 'inputs' ? INPUT_BANKS : OUTPUT_BANKS
    const result: IoReportRow[] = []
    for (const def of defs) {
      const bank = (config[kind] as unknown as Record<string, typeof config.inputs.local>)[def.id]
      if (!bank) continue
      const units = unitsFor(def)
      for (let channel = 1; channel <= def.channels; channel += 1) {
        const unit = units.find(
          (candidate) => channel >= candidate.start && channel <= candidate.end,
        )
        const data = unit ? bank.units[unit.index] : undefined
        const name = data?.channels[channel - (unit?.start ?? 1)]?.trim() ?? ''
        const key = ioDoneKey(kind, def.id, channel)
        const usedBy = usage.get(key) ?? []
        const done = config.done[key] === true
        if (!name && usedBy.length === 0 && !done) continue
        result.push({
          key,
          physical: channelPlaceholder(def, channel),
          bank: def.label,
          unit: data?.name.trim() || unit?.defaultName || '',
          channel,
          name: name || channelPlaceholder(def, channel),
          usage: usedBy,
          done,
        })
      }
    }
    return result
  }

  const inputs = rows('inputs')
  const outputs = rows('outputs')
  const all = [...inputs, ...outputs]
  const desk = graph
    ? `${graph.console.name} · ${graph.console.model}`
    : 'No console snapshot loaded'

  return {
    title: config.name || 'I/O patch plan',
    desk,
    generatedAt: new Date(),
    inputs,
    outputs,
    doneCount: all.filter((row) => row.done).length,
    totalCount: all.length,
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function table(kind: 'inputs' | 'outputs', rows: IoReportRow[]): string {
  if (rows.length === 0) {
    return '<p class="empty">No named or used connections in this section.</p>'
  }
  const destination = kind === 'inputs' ? 'Connected to' : 'Fed from'
  return `
    <table>
      <thead>
        <tr>
          <th class="status">Done</th>
          <th>Port</th>
          <th>Socket / connection name</th>
          <th>Unit</th>
          <th>${destination}</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (row) => `
          <tr class="${row.done ? 'is-done' : 'is-planned'}">
            <td class="status">${row.done ? '☑' : '☐'}</td>
            <td class="mono">${escapeHtml(row.physical)}</td>
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td>${escapeHtml(row.unit)}</td>
            <td>${row.usage.length ? escapeHtml(row.usage.join(', ')) : '<span class="muted">—</span>'}</td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>`
}

export function renderIoReportHtml(report: IoReport): string {
  const remaining = report.totalCount - report.doneCount
  const percent =
    report.totalCount === 0
      ? 0
      : Math.round((report.doneCount / report.totalCount) * 100)
  const generated = report.generatedAt.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(report.title)} — Mixer Maestro I/O report</title>
<style>
  :root { color-scheme: light; }
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.4 Arial, Helvetica, sans-serif; color: #1a2328; margin: 0; }
  h1 { font-size: 20pt; margin: 0 0 2mm; letter-spacing: -0.02em; }
  h2 { font-size: 13pt; margin: 8mm 0 2mm; page-break-after: avoid; }
  .eyebrow { font-size: 8pt; letter-spacing: .12em; text-transform: uppercase; color: #66757b; }
  .meta { display: flex; gap: 8mm; flex-wrap: wrap; color: #4f5e64; font-size: 9pt; margin-top: 3mm; }
  .summary { display: flex; gap: 5mm; margin: 5mm 0 2mm; padding: 3mm 4mm; border: 1px solid #ccd6da; background: #f4f7f8; font-size: 9.5pt; }
  .summary strong { font-size: 14pt; display: block; color: #173f35; }
  .summary .warn strong { color: #8a5700; }
  table { width: 100%; border-collapse: collapse; font-size: 8.8pt; }
  th { text-align: left; background: #e9eff1; border-bottom: 1px solid #aebdc2; padding: 1.8mm 1.5mm; font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; }
  td { border-bottom: 1px solid #dbe3e5; padding: 1.7mm 1.5mm; vertical-align: top; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  .status { width: 12mm; text-align: center; font-size: 12pt; }
  .is-done .status { color: #18794e; }
  .is-planned .status { color: #9a6700; }
  .mono { font-family: "Courier New", monospace; font-size: 8.4pt; white-space: nowrap; }
  .muted { color: #7c8a90; }
  .empty { color: #7c8a90; padding: 3mm 0; }
  .footer { margin-top: 8mm; padding-top: 2mm; border-top: 1px solid #ccd6da; color: #7c8a90; font-size: 8pt; }
  .no-print { margin: 0 0 6mm; padding: 4mm; background: #173f35; color: white; border-radius: 2mm; }
  .no-print button { padding: 2mm 4mm; margin-left: 4mm; }
  @media print { .no-print { display: none; } }
</style>
</head>
<body>
  <div class="no-print">
    Choose <strong>Save as PDF</strong> in the print dialog.
    <button onclick="window.print()">Print / Save PDF</button>
  </div>
  <p class="eyebrow">Mixer Maestro · I/O patch report</p>
  <h1>${escapeHtml(report.title)}</h1>
  <div class="meta">
    <span>${escapeHtml(report.desk)}</span>
    <span>Generated ${escapeHtml(generated)}</span>
  </div>
  <div class="summary">
    <div><strong>${report.doneCount}</strong>implemented</div>
    <div class="warn"><strong>${remaining}</strong>outstanding</div>
    <div><strong>${percent}%</strong>complete</div>
  </div>

  <h2>Inputs</h2>
  ${table('inputs', report.inputs)}

  <h2>Outputs</h2>
  ${table('outputs', report.outputs)}

  <p class="footer">Generated by Mixer Maestro. Checkbox status comes from the I/O sheet and is not written to the console.</p>
</body>
</html>`
}
