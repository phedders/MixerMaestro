import type { FlowGraph, FlowNode } from '../../../../packages/core/types.ts'
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export type IoInputBank = 'local' | 'aes50a' | 'aes50b' | 'card' | 'usb' | 'aux'
export type IoOutputBank = IoInputBank | 'p16' | 'aes'
export type IoKind = 'inputs' | 'outputs'

export interface IoUnit {
  name: string
  channels: string[]
}

export interface IoBank {
  name: string
  units: IoUnit[]
}

export interface IoConfig {
  version: 1
  name: string
  inputs: Record<IoInputBank, IoBank>
  outputs: Record<IoOutputBank, IoBank>
  /** Per-socket implementation flags for the patch plan and PDF report. */
  done: Record<string, boolean>
}

export interface BankDef {
  id: string
  kind: IoKind
  /** Section heading in the editor. */
  label: string
  /** Default label for an unnamed physical channel. */
  channelPrefix: string
  channels: number
  unitSize: number
}

export const INPUT_BANKS: BankDef[] = [
  { id: 'local', kind: 'inputs', label: 'Local inputs', channelPrefix: 'Local', channels: 32, unitSize: 16 },
  { id: 'aes50a', kind: 'inputs', label: 'AES50 A — stage units', channelPrefix: 'AES50 A', channels: 48, unitSize: 16 },
  { id: 'aes50b', kind: 'inputs', label: 'AES50 B — stage units', channelPrefix: 'AES50 B', channels: 48, unitSize: 16 },
  { id: 'card', kind: 'inputs', label: 'Card inputs', channelPrefix: 'Card', channels: 32, unitSize: 16 },
  { id: 'usb', kind: 'inputs', label: 'USB inputs', channelPrefix: 'USB In', channels: 32, unitSize: 16 },
  { id: 'aux', kind: 'inputs', label: 'Aux inputs', channelPrefix: 'Aux', channels: 8, unitSize: 8 },
]

export const OUTPUT_BANKS: BankDef[] = [
  { id: 'local', kind: 'outputs', label: 'Local outputs', channelPrefix: 'Out', channels: 16, unitSize: 16 },
  { id: 'aes50a', kind: 'outputs', label: 'AES50 A outputs', channelPrefix: 'AES50 A out', channels: 48, unitSize: 16 },
  { id: 'aes50b', kind: 'outputs', label: 'AES50 B outputs', channelPrefix: 'AES50 B out', channels: 48, unitSize: 16 },
  { id: 'card', kind: 'outputs', label: 'Card outputs', channelPrefix: 'Card out', channels: 32, unitSize: 16 },
  { id: 'usb', kind: 'outputs', label: 'USB outputs', channelPrefix: 'USB out', channels: 32, unitSize: 16 },
  { id: 'aux', kind: 'outputs', label: 'Aux outputs', channelPrefix: 'Aux out', channels: 6, unitSize: 6 },
  { id: 'p16', kind: 'outputs', label: 'P16 outputs', channelPrefix: 'P16', channels: 16, unitSize: 16 },
  { id: 'aes', kind: 'outputs', label: 'AES/EBU outputs', channelPrefix: 'AES', channels: 2, unitSize: 2 },
]

export interface UnitDef {
  index: number
  start: number
  end: number
  defaultName: string
}

export function unitsFor(def: BankDef): UnitDef[] {
  const count = Math.ceil(def.channels / def.unitSize)
  return Array.from({ length: count }, (_, index) => {
    const start = index * def.unitSize + 1
    const end = Math.min(def.channels, start + def.unitSize - 1)
    return {
      index,
      start,
      end,
      defaultName: `${def.channelPrefix} ${start}-${end}`,
    }
  })
}

export function channelPlaceholder(def: BankDef, channel: number): string {
  if (def.kind === 'outputs' && def.id === 'local') return `Out ${pad2(channel)}`
  return `${def.channelPrefix} ${channel}`
}

export function createDefaultIoConfig(name = 'Untitled I/O sheet'): IoConfig {
  const inputs = {} as Record<IoInputBank, IoBank>
  for (const def of INPUT_BANKS) {
    inputs[def.id as IoInputBank] = createBank(def)
  }

  const outputs = {} as Record<IoOutputBank, IoBank>
  for (const def of OUTPUT_BANKS) {
    outputs[def.id as IoOutputBank] = createBank(def)
  }

  return { version: 1, name, inputs, outputs, done: {} }
}

function createBank(def: BankDef): IoBank {
  return {
    name: def.label,
    units: unitsFor(def).map((unit) => ({
      name: unit.defaultName,
      channels: Array.from({ length: unit.end - unit.start + 1 }, () => ''),
    })),
  }
}

/** Stable key for an input or output socket in the patch plan. */
export function ioDoneKey(
  kind: IoKind,
  bankId: string,
  channel: number,
): string {
  return `${kind === 'inputs' ? 'input' : 'output'}:${bankId}:${channel}`
}

export function isIoDone(
  config: IoConfig,
  kind: IoKind,
  bankId: string,
  channel: number,
): boolean {
  return config.done[ioDoneKey(kind, bankId, channel)] === true
}

export function setIoDone(
  config: IoConfig,
  kind: IoKind,
  bankId: string,
  channel: number,
  done: boolean,
): IoConfig {
  const key = ioDoneKey(kind, bankId, channel)
  const next = { ...config.done }
  if (done) next[key] = true
  else delete next[key]
  return { ...config, done: next }
}

function doneMap(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const done: Record<string, boolean> = {}
  for (const [key, flag] of Object.entries(value)) {
    if (flag === true) done[key] = true
  }
  return done
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim().slice(0, 48) : fallback
}

function channelList(value: unknown, length: number): string[] {
  const list = Array.isArray(value) ? value : []
  return Array.from({ length }, (_, index) => text(list[index]))
}

/** Accepts partial, hand-edited or older files and fills in every missing field. */
export function normalizeIoConfig(value: unknown): IoConfig {
  const config = createDefaultIoConfig()
  if (!value || typeof value !== 'object') return config

  const source = value as {
    version?: unknown
    name?: unknown
    inputs?: unknown
    outputs?: unknown
  }

  config.name = text(source.name, config.name)
  config.done = doneMap((source as { done?: unknown }).done)

  for (const kind of ['inputs', 'outputs'] as const) {
    const defs = kind === 'inputs' ? INPUT_BANKS : OUTPUT_BANKS
    const sourceBanks =
      source[kind] && typeof source[kind] === 'object'
        ? (source[kind] as Record<string, unknown>)
        : {}

    for (const def of defs) {
      const raw = sourceBanks[def.id]
      if (!raw || typeof raw !== 'object') continue

      const bank = (config[kind] as Record<string, IoBank>)[def.id]
      const rawBank = raw as {
        name?: unknown
        units?: unknown
        channels?: unknown
      }

      bank.name = text(rawBank.name, bank.name)

      const flat = Array.isArray(rawBank.channels)
        ? channelList(rawBank.channels, def.channels)
        : null

      const rawUnits = Array.isArray(rawBank.units) ? rawBank.units : []

      unitsFor(def).forEach((unit, index) => {
        const target = bank.units[index]
        if (!target) return

        const rawUnit = rawUnits[index]
        if (rawUnit && typeof rawUnit === 'object') {
          const unitData = rawUnit as { name?: unknown; channels?: unknown }
          target.name = text(unitData.name, target.name)
          target.channels = channelList(
            unitData.channels,
            unit.end - unit.start + 1,
          )
        } else if (flat) {
          target.channels = flat.slice(unit.start - 1, unit.end)
        }
      })
    }
  }

  return config
}

export function ioNameFor(
  config: IoConfig,
  kind: IoKind,
  bankId: string,
  channel: number,
): { name: string; unit: string } | null {
  const defs = kind === 'inputs' ? INPUT_BANKS : OUTPUT_BANKS
  const def = defs.find((item) => item.id === bankId)
  if (!def) return null

  const bank = (config[kind] as Record<string, IoBank>)[bankId]
  if (!bank) return null

  const unit = unitsFor(def).find(
    (item) => channel >= item.start && channel <= item.end,
  )
  if (!unit) return null

  const data = bank.units[unit.index]
  if (!data) return null

  const name = data.channels[channel - unit.start]?.trim() ?? ''
  return { name, unit: data.name.trim() }
}

/** Copy names from the I/O sheet onto graph nodes that carry an `ioKey`. */
export function applyIoConfig(graph: FlowGraph, config: IoConfig): FlowGraph {
  let changed = false

  const nodes = graph.nodes.map((node) => {
    if (!node.ioKey) return node

    const [role, bank, rawChannel] = node.ioKey.split(':')
    const kind: IoKind | null =
      role === 'input' ? 'inputs' : role === 'output' ? 'outputs' : null
    if (!kind) return node

    const channel = Number(rawChannel)
    const named = ioNameFor(config, kind, bank, channel)
    if (!named?.name) return node

    changed = true
    const physical = node.physicalLabel ?? node.label
    const defs = kind === 'inputs' ? INPUT_BANKS : OUTPUT_BANKS
    const def = defs.find((item) => item.id === bank)
    const defaultUnit = def
      ? unitsFor(def).find(
          (item) => channel >= item.start && channel <= item.end,
        )?.defaultName
      : undefined
    const unitSuffix =
      named.unit && named.unit !== defaultUnit ? ` · ${named.unit}` : ''

    return {
      ...node,
      label: named.name,
      sublabel:
        kind === 'inputs'
          ? `${physical}${unitSuffix}`
          : `${physical}${node.sublabel ? ` · ${node.sublabel}` : ''}`,
    }
  })

  return changed ? { ...graph, nodes } : graph
}

/**
 * Map an `ioKey` to the strips that currently use it, so the sheet can show
 * "used by Ch 07 Vox" next to a named socket.
 */
export function ioUsage(graph: FlowGraph): Map<string, string[]> {
  const byId = new Map<string, FlowNode>(
    graph.nodes.map((node) => [node.id, node]),
  )
  const usage = new Map<string, string[]>()

  const add = (key: string | undefined, label: string) => {
    if (!key) return
    const list = usage.get(key) ?? []
    if (!list.includes(label)) list.push(label)
    usage.set(key, list)
  }

  for (const edge of graph.edges) {
    if (edge.kind === 'source') {
      add(byId.get(edge.from)?.ioKey, byId.get(edge.to)?.label ?? '')
    } else if (edge.kind === 'output') {
      add(byId.get(edge.to)?.ioKey, byId.get(edge.from)?.label ?? '')
    }
  }

  return usage
}
