import { dbToLevel, levelToDb } from './level.ts'
import type {
  BusState,
  ChannelState,
  FlowEdge,
  FlowGraph,
  FlowNode,
  InsertState,
  MainState,
  MainViewMode,
  Snapshot,
} from './types.ts'

const UNITY = dbToLevel(0)

const MAIN_ST = 'main:st'
const MAIN_M = 'main:m'
const MAIN_L = 'main:l'
const MAIN_C = 'main:c'
const MAIN_R = 'main:r'

export interface GraphOptions {
  /** `auto` follows the desk's /config/mono/mode setting. */
  mainView?: MainViewMode
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function dcaList(mask: number): number[] {
  const groups: number[] = []
  for (let bit = 0; bit < 8; bit += 1) {
    if ((mask & (1 << bit)) !== 0) groups.push(bit + 1)
  }
  return groups
}

function insertBadge(insert: InsertState): string[] {
  if (!insert.on || !insert.label) return []
  return [`INSERT ${insert.label}`]
}

function stereoPair(
  family: 'ch' | 'bus' | 'mtx' | 'auxin',
  id: number,
): string | undefined {
  if (id < 1) return undefined
  const start = id % 2 === 0 ? id - 1 : id
  return `${family}:${start}-${start + 1}`
}

function channelNode(channel: ChannelState): FlowNode {
  return {
    id: `ch:${channel.id}`,
    label: channel.name || `Ch ${pad2(channel.id)}`,
    sublabel: `Ch ${pad2(channel.id)} · ${channel.sourceLabel}`,
    section: 'channel',
    db: levelToDb(channel.fader),
    muted: !channel.on,
    badges: insertBadge(channel.insert),
    dcas: dcaList(channel.dcaMask),
    address: `/ch/${pad2(channel.id)}/mix/fader`,
    stereoPair: channel.stereo
      ? stereoPair('ch', channel.id)
      : undefined,
  }
}

function busNode(bus: BusState): FlowNode {
  return {
    id: `bus:${bus.id}`,
    label: bus.name || `Bus ${pad2(bus.id)}`,
    sublabel: `Bus ${pad2(bus.id)}`,
    section: 'bus',
    db: levelToDb(bus.fader),
    muted: !bus.on,
    badges: insertBadge(bus.insert),
    dcas: dcaList(bus.dcaMask),
    address: `/bus/${pad2(bus.id)}/mix/fader`,
    stereoPair: bus.stereo ? stereoPair('bus', bus.id) : undefined,
  }
}

function fxNode(id: number, type: string): FlowNode {
  return {
    id: `fx:${id}`,
    label: `FX ${id}`,
    sublabel: type || 'No effect',
    section: 'fx',
    db: null,
    muted: false,
    badges: [],
    dcas: [],
    address: `/fx/${pad2(id)}/type`,
  }
}

function outputNode(id: number, sourceLabel: string): FlowNode {
  return {
    id: `out:${id}`,
    label: `Out ${pad2(id)}`,
    sublabel: sourceLabel,
    section: 'output',
    db: null,
    muted: false,
    badges: [],
    dcas: [],
    ioKey: `output:local:${id}`,
    physicalLabel: `Out ${pad2(id)}`,
    address: `/outputs/main/${pad2(id)}/src`,
  }
}

const NAMED_INPUT_BANKS = new Set(['local', 'aes50a', 'aes50b', 'card', 'usb', 'aux'])

function aes50DeviceFor(
  console: Snapshot['console'],
  bank: string,
  channel: number,
): string | null {
  const port =
    bank === 'aes50a' ? 'A' : bank === 'aes50b' ? 'B' : null
  if (!port) return null
  const chain = console.aes50?.find((item) => item.port === port)
  const device = chain?.devices.find(
    (item) => channel >= item.start && channel <= item.end,
  )
  return device?.name ?? null
}

/**
 * Build the display graph from a console snapshot.
 *
 * Silent routes (level 0 / -∞) are kept on the graph so the UI can choose
 * whether to show them. `withoutSilentRoutes` produces the default view.
 * Muted strips are kept (mute is reversible) but flagged.
 */
export function buildGraph(
  snapshot: Snapshot,
  warnings: string[] = [],
  options: GraphOptions = {},
): FlowGraph {
  const deskMode = snapshot.console.monoMode ?? 'LR+M'
  const mainViewMode = options.mainView ?? 'auto'
  const lcr =
    mainViewMode === 'lcr' ||
    (mainViewMode === 'auto' &&
      deskMode.trim().toUpperCase() === 'LCR')

  const nodes = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []
  const usedFx = new Set<number>()
  const insertUse = new Map<number, string[]>()

  function recordInsert(slot: number, label: string) {
    usedFx.add(slot)
    const list = insertUse.get(slot) ?? []
    list.push(label)
    insertUse.set(slot, list)
  }

  function addNode(node: FlowNode) {
    nodes.set(node.id, node)
  }

  function addEdge(
    from: string,
    to: string,
    kind: FlowEdge['kind'],
    level: number,
  ) {
    const db = levelToDb(level)
    edges.push({
      id: `${kind}:${from}->${to}:${edges.length}`,
      from,
      to,
      kind,
      level,
      db: Number.isFinite(db) ? db : null,
    })
  }

  const panWeights = (pan: number) => {
    const value = Math.max(-100, Math.min(100, pan))
    if (value < 0) {
      return { l: -value / 100, c: 1 + value / 100, r: 0 }
    }
    return { l: 0, c: 1 - value / 100, r: value / 100 }
  }

  function addMainEdges(
    from: string,
    strip: {
      mainSt: boolean
      mainMono: boolean
      mainLevel: number
      fader: number
      pan: number
    },
  ) {
    if (lcr) {
      if (strip.mainSt) {
        const weights = panWeights(strip.pan)
        addEdge(from, MAIN_L, 'main', strip.fader * weights.l)
        addEdge(from, MAIN_C, 'main', strip.fader * weights.c)
        addEdge(from, MAIN_R, 'main', strip.fader * weights.r)
      }
      if (strip.mainMono) {
        addEdge(from, MAIN_C, 'main', strip.mainLevel)
      }
      return
    }

    if (strip.mainSt) {
      addEdge(from, MAIN_ST, 'main', strip.fader)
    }
    if (strip.mainMono) {
      addEdge(from, MAIN_M, 'main', strip.mainLevel)
    }
  }

  for (const channel of snapshot.channels) {
    addNode(channelNode(channel))

    if (channel.sourceIndex > 0) {
      const inputId = `in:${channel.sourceKey}`
      if (!nodes.has(inputId)) {
        const stageName = aes50DeviceFor(
          snapshot.console,
          channel.sourceBank,
          channel.sourceNumber,
        )
        addNode({
          id: inputId,
          label: channel.sourceLabel,
          sublabel: stageName
            ? `${stageName} · Console input`
            : 'Console input',
          section: 'input',
          db: null,
          muted: false,
          badges: [],
          dcas: [],
          ioKey: NAMED_INPUT_BANKS.has(channel.sourceBank)
            ? `input:${channel.sourceBank}:${channel.sourceNumber}`
            : undefined,
          physicalLabel: channel.sourceLabel,
        })
      }
      addEdge(inputId, `ch:${channel.id}`, 'source', UNITY)
    }

    for (const send of channel.sends) {
      if (!send.on) continue
      addEdge(`ch:${channel.id}`, `bus:${send.target}`, 'send', send.level)
    }

    addMainEdges(`ch:${channel.id}`, channel)

    if (channel.insert.on && channel.insert.slot) {
      recordInsert(channel.insert.slot, `Ch ${pad2(channel.id)}`)
      addEdge(`ch:${channel.id}`, `fx:${channel.insert.slot}`, 'insert', UNITY)
    }
  }

  for (const aux of snapshot.auxInputs ?? []) {
    const id = `auxin:${aux.id}`
    addNode({
      id,
      label: aux.name || `Aux ${aux.id}`,
      sublabel: 'Aux input',
      section: 'input',
      db: aux.fader,
      muted: !aux.on,
      badges: [],
      dcas: [],
      ioKey: `input:aux:${aux.id}`,
      physicalLabel: `Aux ${aux.id}`,
      address: `/auxin/${pad2(aux.id)}/mix/fader`,
      stereoPair: aux.stereo
        ? stereoPair('auxin', aux.id)
        : undefined,
    })

    for (const send of aux.sends) {
      if (!send.on) continue
      addEdge(id, `bus:${send.target}`, 'send', send.level)
    }

    addMainEdges(id, aux)
  }

  for (const bus of snapshot.buses) {
    addNode(busNode(bus))

    addMainEdges(`bus:${bus.id}`, bus)

    for (const send of bus.matrixSends) {
      if (!send.on) continue
      addEdge(`bus:${bus.id}`, `mtx:${send.target}`, 'matrix', send.level)
    }

    if (bus.insert.on && bus.insert.slot) {
      recordInsert(bus.insert.slot, `Bus ${pad2(bus.id)}`)
      addEdge(`bus:${bus.id}`, `fx:${bus.insert.slot}`, 'insert', UNITY)
    }
  }

  for (const matrix of snapshot.matrices) {
    addNode({
      id: `mtx:${matrix.id}`,
      label: matrix.name || `Matrix ${matrix.id}`,
      sublabel: `Matrix ${matrix.id}`,
      section: 'matrix',
      db: levelToDb(matrix.fader),
      muted: !matrix.on,
      badges: insertBadge(matrix.insert),
      dcas: [],
      address: `/mtx/${pad2(matrix.id)}/mix/fader`,
      stereoPair: matrix.stereo ? stereoPair('mtx', matrix.id) : undefined,
    })

    if (matrix.insert.on && matrix.insert.slot) {
      recordInsert(matrix.insert.slot, `Matrix ${matrix.id}`)
      addEdge(`mtx:${matrix.id}`, `fx:${matrix.insert.slot}`, 'insert', UNITY)
    }
  }

  const stMain = snapshot.mains.find((main) => main.id === 'st')
  const monoMain = snapshot.mains.find((main) => main.id === 'm')

  function addMainNode(
    id: string,
    label: string,
    sublabel: string,
    main: MainState,
  ) {
    addNode({
      id,
      label,
      sublabel,
      section: 'main',
      db: levelToDb(main.fader),
      muted: !main.on,
      badges: insertBadge(main.insert),
      dcas: [],
      address: `/main/${main.id}/mix/fader`,
    })
  }

  function addMainInserts(ids: string[], label: string, main: MainState) {
    if (!main.insert.on || !main.insert.slot) return
    recordInsert(main.insert.slot, label)
    for (const id of ids) {
      addEdge(id, `fx:${main.insert.slot}`, 'insert', UNITY)
    }
  }

  if (lcr) {
    if (stMain) {
      addMainNode(MAIN_L, 'Main L', 'Left — LCR', stMain)
      addMainNode(MAIN_R, 'Main R', 'Right — LCR', stMain)
      for (const send of stMain.matrixSends) {
        if (!send.on) continue
        addEdge(MAIN_L, `mtx:${send.target}`, 'matrix', send.level)
        addEdge(MAIN_R, `mtx:${send.target}`, 'matrix', send.level)
      }
      addMainInserts([MAIN_L, MAIN_R], 'Main L/R', stMain)
    }
    if (monoMain) {
      addMainNode(MAIN_C, 'Main C', 'Center — LCR', monoMain)
      for (const send of monoMain.matrixSends) {
        if (!send.on) continue
        addEdge(MAIN_C, `mtx:${send.target}`, 'matrix', send.level)
      }
      addMainInserts([MAIN_C], 'Main C', monoMain)
    }
  } else {
    for (const main of snapshot.mains) {
      const id = main.id === 'st' ? MAIN_ST : MAIN_M
      addMainNode(
        id,
        main.name,
        main.id === 'st' ? 'Main stereo' : 'Main mono / center',
        main,
      )
      for (const send of main.matrixSends) {
        if (!send.on) continue
        addEdge(id, `mtx:${send.target}`, 'matrix', send.level)
      }
      addMainInserts(
        [id],
        main.id === 'st' ? 'Main L/R' : 'Main M/C',
        main,
      )
    }
  }

  for (const slot of snapshot.fx) {
    if (!usedFx.has(slot.id)) continue
    addNode(fxNode(slot.id, slot.type))
  }

  for (const slot of usedFx) {
    if (nodes.has(`fx:${slot}`)) continue
    addNode(fxNode(slot, ''))
  }

  for (const output of snapshot.outputs) {
    const target = outputSourceTarget(output.sourceIndex, lcr)
    if (!target) continue

    if (!nodes.has(target.id)) {
      const fallback = fallbackNode(target.id, snapshot)
      if (!fallback) continue
      addNode(fallback)
    }

    addNode(outputNode(output.id, output.sourceLabel))
    addEdge(target.id, `out:${output.id}`, 'output', UNITY)
  }

  const used = new Set<string>(
    lcr ? [MAIN_L, MAIN_C, MAIN_R] : [MAIN_ST, MAIN_M],
  )
  for (const edge of edges) {
    used.add(edge.from)
    used.add(edge.to)
  }

  const dcaMembers = new Map<number, string[]>()
  for (const channel of snapshot.channels) {
    for (const dca of dcaList(channel.dcaMask)) {
      const list = dcaMembers.get(dca) ?? []
      list.push(`ch:${channel.id}`)
      dcaMembers.set(dca, list)
    }
  }
  for (const bus of snapshot.buses) {
    for (const dca of dcaList(bus.dcaMask)) {
      const list = dcaMembers.get(dca) ?? []
      list.push(`bus:${bus.id}`)
      dcaMembers.set(dca, list)
    }
  }

  const activeDcas = (snapshot.dcas ?? [])
    .map((dca) => ({
      ...dca,
      members: dcaMembers.get(dca.id) ?? [],
    }))
    .filter((dca) => dca.members.length > 0)

  return {
    generatedAt: snapshot.fetchedAt,
    source: snapshot.source,
    console: snapshot.console,
    mainView: { mode: mainViewMode, lcr, deskMode },
    nodes: [...nodes.values()].filter((node) => used.has(node.id)),
    edges,
    dcas: activeDcas,
    fxRack: snapshot.fx
      .filter((slot) => slot.type !== 'Empty' || usedFx.has(slot.id))
      .map((slot) => ({
        id: slot.id,
        type: slot.type,
        insertAt: insertUse.get(slot.id)?.join(', ') ?? null,
      })),
    warnings,
  }
}

function outputSourceTarget(
  sourceIndex: number,
  lcr: boolean,
): { id: string; section: 'bus' | 'matrix' | 'main' | 'channel' | 'fx' } | null {
  if (sourceIndex === 1) {
    return { id: lcr ? MAIN_L : MAIN_ST, section: 'main' }
  }
  if (sourceIndex === 2) {
    return { id: lcr ? MAIN_R : MAIN_ST, section: 'main' }
  }
  if (sourceIndex === 3) {
    return { id: lcr ? MAIN_C : MAIN_M, section: 'main' }
  }
  if (sourceIndex >= 4 && sourceIndex <= 19) {
    return { id: `bus:${sourceIndex - 3}`, section: 'bus' }
  }
  if (sourceIndex >= 20 && sourceIndex <= 25) {
    return { id: `mtx:${sourceIndex - 19}`, section: 'matrix' }
  }
  if (sourceIndex >= 26 && sourceIndex <= 57) {
    return { id: `ch:${sourceIndex - 25}`, section: 'channel' }
  }
  if (sourceIndex >= 66 && sourceIndex <= 73) {
    return { id: `fx:${Math.floor((sourceIndex - 66) / 2) + 1}`, section: 'fx' }
  }
  return null
}

/**
 * Output routing can point at a strip that has no other edge. Recreate the
 * minimal node so the output does not disappear from the diagram.
 */
function fallbackNode(id: string, snapshot: Snapshot): FlowNode | null {
  const [kind, rawId] = id.split(':')
  const numeric = Number(rawId)

  if (kind === 'bus') {
    const bus = snapshot.buses.find((item) => item.id === numeric)
    return bus ? busNode(bus) : null
  }
  if (kind === 'channel') {
    const channel = snapshot.channels.find((item) => item.id === numeric)
    return channel ? channelNode(channel) : null
  }
  if (kind === 'matrix') {
    const matrix = snapshot.matrices.find((item) => item.id === numeric)
    if (!matrix) return null
    return {
      id,
      label: matrix.name || `Matrix ${matrix.id}`,
      sublabel: `Matrix ${matrix.id}`,
      section: 'matrix',
      db: levelToDb(matrix.fader),
      muted: !matrix.on,
      badges: insertBadge(matrix.insert),
      dcas: [],
      address: `/mtx/${pad2(matrix.id)}/mix/fader`,
    }
  }
  if (kind === 'fx') {
    const slot = snapshot.fx.find((item) => item.id === numeric)
    return fxNode(numeric, slot?.type ?? '')
  }
  return null
}

/** Remove routes at -∞ and any node that is left without a route. */
export function withoutSilentRoutes(graph: FlowGraph): FlowGraph {
  const edges = graph.edges.filter((edge) => edge.db !== null)
  const connected = new Set<string>()
  for (const edge of edges) {
    connected.add(edge.from)
    connected.add(edge.to)
  }

  return {
    ...graph,
    edges,
    nodes: graph.nodes.filter(
      (node) => connected.has(node.id) || node.section === 'main',
    ),
    dcas: graph.dcas
      .map((dca) => ({
        ...dca,
        members: dca.members.filter((id) => connected.has(id)),
      }))
      .filter((dca) => dca.members.length > 0),
  }
}

/** Remove routes leaving a muted strip and prune nodes left without a route. */
export function withoutMutedRoutes(graph: FlowGraph): FlowGraph {
  const muted = new Set(
    graph.nodes.filter((node) => node.muted).map((node) => node.id),
  )
  const edges = graph.edges.filter((edge) => !muted.has(edge.from))
  const connected = new Set<string>()
  for (const edge of edges) {
    connected.add(edge.from)
    connected.add(edge.to)
  }

  return {
    ...graph,
    edges,
    nodes: graph.nodes.filter(
      (node) => connected.has(node.id) || node.section === 'main',
    ),
    dcas: graph.dcas
      .map((dca) => ({
        ...dca,
        members: dca.members.filter((id) => connected.has(id)),
      }))
      .filter((dca) => dca.members.length > 0),
  }
}
