import type { OscArgument } from '../osc.ts'
import type {
  AuxInputState,
  BusState,
  ChannelState,
  ConsoleInfo,
  DcaState,
  FxSlotState,
  InputBankId,
  InsertState,
  MainState,
  MatrixState,
  OutputState,
  SendState,
  Snapshot,
} from '../types.ts'
import {
  channelSourceLabel,
  colorFor,
  outputSourceLabel,
  parseChannelSource,
  parseInsertSelection,
  parseOutputSource,
} from './maps.ts'
import { pad2 } from './util.ts'

type Raw = Map<string, OscArgument[]>

function first(raw: Raw, address: string): OscArgument | undefined {
  return raw.get(address)?.[0]
}

function numeric(value: OscArgument | undefined, fallback = 0): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

function num(raw: Raw, address: string, fallback = 0): number {
  return numeric(first(raw, address), fallback)
}

function bool(raw: Raw, address: string, fallback = false): boolean {
  const value = first(raw, address)
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    if (/^(on|true)$/i.test(value)) return true
    if (/^(off|false)$/i.test(value)) return false
    return Number(value) !== 0
  }
  return fallback
}

function text(raw: Raw, address: string, fallback = ''): string {
  const value = first(raw, address)
  if (typeof value === 'string') return value.trim() || fallback
  if (typeof value === 'number') return String(value)
  return fallback
}

function color(raw: Raw, address: string): string {
  const value = first(raw, address)
  return colorFor(typeof value === 'string' || typeof value === 'number' ? value : 0)
}

function insert(raw: Raw, base: string): InsertState {
  const selection = parseInsertSelection(first(raw, `${base}/insert/sel`))
  return {
    on: bool(raw, `${base}/insert/on`),
    slot: selection.slot,
    label: selection.label,
    position: num(raw, `${base}/insert/pos`),
  }
}

function clampPan(value: number): number {
  return Math.max(-100, Math.min(100, value))
}

function stereoLinked(
  raw: Raw,
  family: 'chlink' | 'buslink' | 'mtxlink' | 'auxlink',
  id: number,
): boolean {
  const start = id % 2 === 0 ? id - 1 : id
  return bool(raw, `/config/${family}/${start}-${start + 1}`)
}

function sends(raw: Raw, base: string, count: number): SendState[] {
  return Array.from({ length: count }, (_, index) => {
    const target = index + 1
    return {
      target,
      level: num(raw, `${base}/mix/${pad2(target)}/level`, 0),
      on: bool(raw, `${base}/mix/${pad2(target)}/on`, false),
    }
  })
}

interface InputRouting {
  blocks: Array<{ bank: InputBankId; start: number } | null>
  aux: { bank: InputBankId; start: number } | null
  /** `/config/userrout/in/01…32`, 0..168, one entry per user-input slot. */
  user: Array<number | undefined>
}

function blockName(raw: Raw, address: string): string {
  const value = first(raw, address)
  if (typeof value === 'number') return INPUT_BLOCK_NAMES[value] ?? ''
  if (typeof value === 'string') return value.trim()
  return ''
}

function parseRoutingToken(token: string | undefined): { bank: InputBankId; start: number } | null {
  if (!token) return null
  const match = /^(AN|A|B|CARD|UIN|UOUT|OUT|P16|AUX)(\d+)?(?:-(\d+))?$/i.exec(token.trim())
  if (!match) return null

  const prefix = match[1].toUpperCase()
  const start = match[2] ? Number(match[2]) : 1
  const bank: InputBankId =
    prefix === 'AN'
      ? 'local'
      : prefix === 'A'
        ? 'aes50a'
        : prefix === 'B'
          ? 'aes50b'
          : prefix === 'CARD'
            ? 'card'
            : prefix === 'AUX'
              ? 'aux'
              : prefix === 'P16'
                ? 'p16'
                : prefix === 'UIN'
                  ? 'user'
                  : prefix === 'OUT' || prefix === 'UOUT'
                    ? 'out'
                    : 'unknown'

  return { bank, start }
}

function readInputRouting(raw: Raw): InputRouting {
  const paths = ['1-8', '9-16', '17-24', '25-32']
  const user = Array.from({ length: 32 }, (_, index) => {
    const value = first(raw, `/config/userrout/in/${pad2(index + 1)}`)
    if (typeof value === 'number') return value
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      return Number(value.trim())
    }
    return undefined
  })

  return {
    blocks: paths.map((path) =>
      parseRoutingToken(blockName(raw, `/config/routing/IN/${path}`)),
    ),
    aux: parseRoutingToken(blockName(raw, '/config/routing/IN/AUX')),
    user,
  }
}

interface ResolvedInput {
  bank: InputBankId
  number: number
  key: string
  label: string
}

function userRouteSource(value: number): ResolvedInput | null {
  if (value <= 0) return null
  if (value <= 32) {
    return {
      bank: 'local',
      number: value,
      key: `local:${value}`,
      label: inputSourceLabel('local', value),
    }
  }
  if (value <= 80) {
    const number = value - 32
    return {
      bank: 'aes50a',
      number,
      key: `aes50a:${number}`,
      label: inputSourceLabel('aes50a', number),
    }
  }
  if (value <= 128) {
    const number = value - 80
    return {
      bank: 'aes50b',
      number,
      key: `aes50b:${number}`,
      label: inputSourceLabel('aes50b', number),
    }
  }
  if (value <= 160) {
    const number = value - 128
    return {
      bank: 'card',
      number,
      key: `card:${number}`,
      label: inputSourceLabel('card', number),
    }
  }
  if (value <= 166) {
    const number = value - 160
    return {
      bank: 'aux',
      number,
      key: `aux:${number}`,
      label: inputSourceLabel('aux', number),
    }
  }
  if (value === 167 || value === 168) {
    const number = value - 166
    return {
      bank: 'talkback',
      number,
      key: `talkback:${number}`,
      label: inputSourceLabel('talkback', number),
    }
  }
  return null
}

function resolveUserSlot(slot: number, routing: InputRouting): ResolvedInput {
  const value = routing.user[slot - 1]
  const mapped = typeof value === 'number' ? userRouteSource(value) : null
  if (mapped) return mapped
  return {
    bank: 'user',
    number: slot,
    key: `user:${slot}`,
    label: inputSourceLabel('user', slot),
  }
}

function inputSourceLabel(bank: InputBankId, number: number): string {
  switch (bank) {
    case 'local':
      return `Local ${number}`
    case 'aes50a':
      return `AES50 A ${number}`
    case 'aes50b':
      return `AES50 B ${number}`
    case 'card':
      return `Card ${number}`
    case 'aux':
      return `Aux ${number}`
    case 'usb':
      return `USB In ${number}`
    case 'user':
      return `User In ${number}`
    case 'talkback':
      return number === 1 ? 'TB Internal' : 'TB External'
    case 'p16':
      return `P16 ${number}`
    case 'out':
      return `Out ${pad2(number)}`
    case 'fx': {
      const pair = Math.floor((number - 1) / 2) + 1
      return `FX ${pair}${number % 2 === 1 ? 'L' : 'R'}`
    }
    case 'bus':
      return `Bus ${pad2(number)}`
    case 'off':
      return 'OFF'
    default:
      return `Input ${number}`
  }
}

function resolveInputSource(
  sourceIndex: number,
  routing: InputRouting,
): { bank: InputBankId; number: number; key: string; label: string } {
  if (sourceIndex <= 0) {
    return { bank: 'off', number: 0, key: 'off:0', label: 'OFF' }
  }

  if (sourceIndex <= 32) {
    const block = routing.blocks[Math.floor((sourceIndex - 1) / 8)]
    if (block) {
      const number = block.start + ((sourceIndex - 1) % 8)
      if (block.bank === 'user') return resolveUserSlot(number, routing)
      return {
        bank: block.bank,
        number,
        key: `${block.bank}:${number}`,
        label: inputSourceLabel(block.bank, number),
      }
    }
    return {
      bank: 'unknown',
      number: sourceIndex,
      key: `slot:${sourceIndex}`,
      label: `Input ${sourceIndex}`,
    }
  }

  if (sourceIndex <= 38) {
    const number = sourceIndex - 32
    if (routing.aux) {
      const physical = routing.aux.start + number - 1
      if (routing.aux.bank === 'user') {
        return resolveUserSlot(physical, routing)
      }
      return {
        bank: routing.aux.bank,
        number: physical,
        key: `${routing.aux.bank}:${physical}`,
        label: inputSourceLabel(routing.aux.bank, physical),
      }
    }
    return {
      bank: 'aux',
      number,
      key: `aux:${number}`,
      label: inputSourceLabel('aux', number),
    }
  }

  if (sourceIndex <= 40) {
    const number = sourceIndex - 38
    return {
      bank: 'usb',
      number,
      key: `usb:${number}`,
      label: inputSourceLabel('usb', number),
    }
  }

  if (sourceIndex <= 48) {
    const number = sourceIndex - 40
    return {
      bank: 'fx',
      number,
      key: `fx:${number}`,
      label: inputSourceLabel('fx', number),
    }
  }

  if (sourceIndex <= 64) {
    const number = sourceIndex - 48
    return {
      bank: 'bus',
      number,
      key: `bus:${number}`,
      label: inputSourceLabel('bus', number),
    }
  }

  return {
    bank: 'unknown',
    number: sourceIndex,
    key: `slot:${sourceIndex}`,
    label: channelSourceLabel(sourceIndex),
  }
}

function auxInput(raw: Raw, id: number): AuxInputState {
  const base = `/auxin/${pad2(id)}`
  return {
    id,
    name: text(raw, `${base}/config/name`, `Aux ${id}`),
    color: color(raw, `${base}/config/color`),
    fader: num(raw, `${base}/mix/fader`, 0),
    on: bool(raw, `${base}/mix/on`, true),
    mainSt: bool(raw, `${base}/mix/st`, false),
    mainMono: bool(raw, `${base}/mix/mono`, false),
    mainLevel: num(raw, `${base}/mix/mlevel`, 0),
    pan: clampPan(num(raw, `${base}/mix/pan`, 0)),
    sends: sends(raw, base, 16),
    stereo: stereoLinked(raw, 'auxlink', id),
  }
}

function channel(raw: Raw, id: number, routing: InputRouting): ChannelState {
  const base = `/ch/${pad2(id)}`
  const sourceIndex = parseChannelSource(first(raw, `${base}/config/source`))
  const source = resolveInputSource(sourceIndex, routing)
  return {
    id,
    name: text(raw, `${base}/config/name`, `Ch ${pad2(id)}`),
    color: color(raw, `${base}/config/color`),
    sourceIndex,
    sourceLabel: source.label,
    sourceBank: source.bank,
    sourceNumber: source.number,
    sourceKey: source.key,
    fader: num(raw, `${base}/mix/fader`, 0),
    on: bool(raw, `${base}/mix/on`, true),
    mainSt: bool(raw, `${base}/mix/st`, false),
    mainMono: bool(raw, `${base}/mix/mono`, false),
    mainLevel: num(raw, `${base}/mix/mlevel`, 0),
    pan: clampPan(num(raw, `${base}/mix/pan`, 0)),
    sends: sends(raw, base, 16),
    insert: insert(raw, base),
    dcaMask: num(raw, `${base}/grp/dca`, 0),
    stereo: stereoLinked(raw, 'chlink', id),
  }
}

function bus(raw: Raw, id: number): BusState {
  const base = `/bus/${pad2(id)}`
  return {
    id,
    name: text(raw, `${base}/config/name`, `Bus ${pad2(id)}`),
    color: color(raw, `${base}/config/color`),
    fader: num(raw, `${base}/mix/fader`, 0),
    on: bool(raw, `${base}/mix/on`, true),
    mainSt: bool(raw, `${base}/mix/st`, false),
    mainMono: bool(raw, `${base}/mix/mono`, false),
    mainLevel: num(raw, `${base}/mix/mlevel`, 0),
    pan: clampPan(num(raw, `${base}/mix/pan`, 0)),
    matrixSends: sends(raw, base, 6),
    insert: insert(raw, base),
    dcaMask: num(raw, `${base}/grp/dca`, 0),
    stereo: stereoLinked(raw, 'buslink', id),
  }
}

function matrix(raw: Raw, id: number): MatrixState {
  const base = `/mtx/${pad2(id)}`
  return {
    id,
    name: text(raw, `${base}/config/name`, `Matrix ${id}`),
    color: color(raw, `${base}/config/color`),
    fader: num(raw, `${base}/mix/fader`, 0),
    on: bool(raw, `${base}/mix/on`, true),
    insert: insert(raw, base),
    stereo: stereoLinked(raw, 'mtxlink', id),
  }
}

function main(raw: Raw, id: 'st' | 'm'): MainState {
  const base = `/main/${id}`
  return {
    id,
    name: text(raw, `${base}/config/name`, id === 'st' ? 'Main L/R' : 'Main M/C'),
    fader: num(raw, `${base}/mix/fader`, 0),
    on: bool(raw, `${base}/mix/on`, true),
    matrixSends: sends(raw, base, 6),
    insert: insert(raw, base),
  }
}

function dca(raw: Raw, id: number): DcaState {
  const base = `/dca/${id}`
  return {
    id,
    name: text(raw, `${base}/config/name`, `DCA ${id}`),
    color: color(raw, `${base}/config/color`),
    fader: num(raw, `${base}/fader`, 0),
    on: bool(raw, `${base}/on`, true),
  }
}

const FX_NAMES_1_4 = [
  'Hall Reverb',
  'Ambiance',
  'Rich Plate Reverb',
  'Room Reverb',
  'Chamber Reverb',
  'Plate Reverb',
  'Vintage Reverb',
  'Vintage Room',
  'Gated Reverb',
  'Reverse Reverb',
  'Stereo Delay',
  '3-Tap Delay',
  'Rhythm Delay',
  'Stereo Chorus',
  'Stereo Flanger',
  'Stereo Phaser',
  'Dimension-C',
  'Mood Filter',
  'Rotary Speaker',
  'Tremolo/Panner',
  'Suboctaver',
  'Delay+Chamber',
  'Chorus+Chamber',
  'Flanger+Chamber',
  'Delay+Chorus',
  'Delay+Flanger',
  'Modulation Delay',
  'Dual Graphic EQ',
  'Stereo Graphic EQ',
  'Dual TrueEQ',
  'Stereo TrueEQ',
  'Dual DeEsser',
  'Stereo DeEsser',
  'Stereo Xtec EQ1',
  'Dual Xtec EQ1',
  'Stereo Xtec EQ5',
  'Dual Xtec EQ5',
  'Wave Designer',
  'Precision Limiter',
  'Combinator',
  'Dual Combinator',
  'Fair Comp',
  'M/S Fair Comp',
  'Dual Fair Comp',
  'Leisure Comp',
  'Dual Leisure Comp',
  'Ultimo Comp',
  'Dual Ultimo Comp',
  'Dual Enhancer',
  'Stereo Enhancer',
  'Dual Exciter',
  'Stereo Exciter',
  'Stereo Imager',
  'Edison EX1',
  'Sound Maxer',
  'Dual Guitar Amp',
  'Stereo Guitar Amp',
  'Dual Tube Stage',
  'Stereo Tube Stage',
  'Dual Pitch Shifter',
  'Stereo Pitch',
]

const FX_NAMES_5_8 = [
  'Dual Graphic EQ',
  'Stereo Graphic EQ',
  'Dual TrueEQ',
  'Stereo TrueEQ',
  'Dual DeEsser',
  'Stereo DeEsser',
  'Stereo Xtec EQ1',
  'Dual Xtec EQ1',
  'Stereo Xtec EQ5',
  'Dual Xtec EQ5',
  'Wave Designer',
  'Precision Limiter',
  'Fair Comp',
  'M/S Fair Comp',
  'Dual Fair Comp',
  'Leisure Comp',
  'Dual Leisure Comp',
  'Ultimo Comp',
  'Dual Ultimo Comp',
  'Dual Enhancer',
  'Stereo Enhancer',
  'Dual Exciter',
  'Stereo Exciter',
  'Stereo Imager',
  'Edison EX1',
  'Sound Maxer',
  'Dual Guitar Amp',
  'Stereo Guitar Amp',
  'Dual Tube Stage',
  'Stereo Tube Stage',
  'Stereo Phaser',
  'Mood Filter',
  'Tremolo/Panner',
  'Suboctaver',
]

function fxType(raw: Raw, id: number): string {
  const value = first(raw, `/fx/${id}/type`)
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && value >= 0) {
    const names = id <= 4 ? FX_NAMES_1_4 : FX_NAMES_5_8
    return names[value] ?? `Effect ${value}`
  }
  return 'Empty'
}

const ROUTING_MODE = ['REC', 'PLAY']
const MONO_MODE = ['LR+M', 'LCR']

/**
 * `/-stat/aes50/[A,B]` model codes. The chain string starts with up to four
 * device codes, followed by six preamp-type characters.
 */
const AES50_DEVICES: Record<string, { name: string; inputs: number }> = {
  A: { name: 'S16', inputs: 16 },
  B: { name: 'X32 Compact', inputs: 16 },
  C: { name: 'X32', inputs: 32 },
  D: { name: 'DL251', inputs: 48 },
  E: { name: 'DL251', inputs: 48 },
  F: { name: 'S16B', inputs: 16 },
  G: { name: 'Z32', inputs: 32 },
  H: { name: 'T8', inputs: 8 },
  I: { name: 'X32 Producer', inputs: 16 },
  J: { name: 'X32 Rack', inputs: 16 },
  K: { name: 'X32 Core', inputs: 0 },
  L: { name: 'M32', inputs: 32 },
  M: { name: 'M32R', inputs: 16 },
  N: { name: 'DL16', inputs: 16 },
  O: { name: 'DL16B', inputs: 16 },
  P: { name: 'SD16', inputs: 16 },
  Q: { name: 'SD16B', inputs: 16 },
  R: { name: 'SD8', inputs: 8 },
  S: { name: 'SD8B', inputs: 8 },
  T: { name: 'DL15X', inputs: 16 },
  U: { name: 'DL15X', inputs: 16 },
  V: { name: 'DL231', inputs: 24 },
  W: { name: 'S32', inputs: 32 },
  X: { name: 'S32B', inputs: 32 },
  Y: { name: 'DL32', inputs: 32 },
  Z: { name: 'DL32B', inputs: 32 },
  a: { name: 'M32C', inputs: 16 },
}

function readAes50(raw: Raw): {
  ports: ConsoleInfo['aes50']
  state: ConsoleInfo['aes50State']
} {
  const ports: NonNullable<ConsoleInfo['aes50']> = []

  for (const port of ['A', 'B'] as const) {
    const value = first(raw, `/-stat/aes50/${port}`)
    if (typeof value !== 'string' || !value.trim()) continue

    const codes = [...value.slice(0, 4)]
    const devices = []
    let start = 1
    for (const code of codes) {
      if (!code.trim() || code === '-') continue
      const info = AES50_DEVICES[code] ?? { name: code, inputs: 16 }
      if (info.inputs <= 0) continue
      devices.push({
        code,
        name: info.name,
        inputs: info.inputs,
        start,
        end: start + info.inputs - 1,
      })
      start += info.inputs
    }

    if (devices.length > 0) {
      ports.push({ port, devices, inputs: start - 1 })
    }
  }

  const state = first(raw, '/-stat/aes50/state')
  return {
    ports: ports.length > 0 ? ports : undefined,
    state:
      typeof state === 'number'
        ? state
        : typeof state === 'string' && /^\d+$/.test(state)
          ? Number(state)
          : undefined,
  }
}
const INPUT_BLOCK_NAMES = [
  'AN1-8',
  'AN9-16',
  'AN17-24',
  'AN25-32',
  'A1-8',
  'A9-16',
  'A17-24',
  'A25-32',
  'A33-40',
  'A41-48',
  'B1-8',
  'B9-16',
  'B17-24',
  'B25-32',
  'B33-40',
  'B41-48',
  'CARD1-8',
  'CARD9-16',
  'CARD17-24',
  'CARD25-32',
  'UIN1-8',
  'UIN9-16',
  'UIN17-24',
  'UIN25-32',
]

function inputBlock(raw: Raw, path: string): string {
  const value = first(raw, path)
  if (typeof value === 'number') return INPUT_BLOCK_NAMES[value] ?? `Block ${value}`
  if (typeof value === 'string' && value.trim()) return value.trim()
  return '—'
}

export function parseSnapshot(
  raw: Raw,
  consoleInfo: ConsoleInfo,
  source: 'live' | 'demo' | 'file',
  fetchedAt: number,
): Snapshot {
  const monoMode = first(raw, '/config/mono/mode')
  const routingMode = first(raw, '/config/routing/routswitch')
  const aes50 = readAes50(raw)

  const console: ConsoleInfo = {
    ...consoleInfo,
    monoMode:
      typeof monoMode === 'number'
        ? (MONO_MODE[monoMode] ?? String(monoMode))
        : typeof monoMode === 'string'
          ? monoMode
          : undefined,
    routingMode:
      typeof routingMode === 'number'
        ? (ROUTING_MODE[routingMode] ?? String(routingMode))
        : typeof routingMode === 'string'
          ? routingMode
          : undefined,
    globals: [
      { label: 'Input 1-8', value: inputBlock(raw, '/config/routing/IN/1-8') },
      { label: 'Input 9-16', value: inputBlock(raw, '/config/routing/IN/9-16') },
      { label: 'Input 17-24', value: inputBlock(raw, '/config/routing/IN/17-24') },
      { label: 'Input 25-32', value: inputBlock(raw, '/config/routing/IN/25-32') },
      { label: 'Aux inputs', value: inputBlock(raw, '/config/routing/IN/AUX') },
    ],
    aes50: aes50.ports,
    aes50State: aes50.state,
  }

  const outputs: OutputState[] = Array.from({ length: 16 }, (_, index) => {
    const id = index + 1
    const sourceIndex = parseOutputSource(first(raw, `/outputs/main/${pad2(id)}/src`))
    return { id, sourceIndex, sourceLabel: outputSourceLabel(sourceIndex) }
  })

  const inputRouting = readInputRouting(raw)

  return {
    console,
    source,
    fetchedAt,
    channels: Array.from({ length: 32 }, (_, index) =>
      channel(raw, index + 1, inputRouting),
    ),
    auxInputs: Array.from({ length: 8 }, (_, index) =>
      auxInput(raw, index + 1),
    ),
    buses: Array.from({ length: 16 }, (_, index) => bus(raw, index + 1)),
    matrices: Array.from({ length: 6 }, (_, index) => matrix(raw, index + 1)),
    mains: [main(raw, 'st'), main(raw, 'm')],
    fx: (Array.from({ length: 8 }, (_, index) => index + 1) as number[]).map(
      (id) => ({ id, type: fxType(raw, id) }) as FxSlotState,
    ),
    outputs,
    dcas: Array.from({ length: 8 }, (_, index) => dca(raw, index + 1)),
  }
}
