export type Section =
  | 'input'
  | 'channel'
  | 'bus'
  | 'matrix'
  | 'main'
  | 'fx'
  | 'output'

export type EdgeKind =
  | 'source'
  | 'send'
  | 'main'
  | 'matrix'
  | 'insert'
  | 'output'

export type ConsoleMode = 'demo' | 'live' | 'file'

export interface Aes50Device {
  /** Single-character model code from `/-stat/aes50/[A,B]`. */
  code: string
  /** Human-readable model, e.g. `S16`, `SD8`, `S32`. */
  name: string
  inputs: number
  /** First AES50 input channel, 1-based. */
  start: number
  /** Last AES50 input channel, 1-based. */
  end: number
}

export interface Aes50Port {
  port: 'A' | 'B'
  devices: Aes50Device[]
  /** Total inputs contributed by the detected chain. */
  inputs: number
}

export interface ConsoleInfo {
  name: string
  model: string
  firmware: string
  host?: string
  port: number
  /** Connection path used by the bridge. */
  via?: ConnectionVia
  monoMode?: string
  routingMode?: string
  globals?: { label: string; value: string }[]
  /** Detected AES50 stage-box chains. */
  aes50?: Aes50Port[]
  /** Raw `/-stat/aes50/state` bit field. */
  aes50State?: number
}

export interface SendState {
  /** Bus or matrix number, depending on the owning strip. */
  target: number
  level: number
  on: boolean
}

export interface InsertState {
  on: boolean
  /** FX slot 1..8, or null when the insert is off / not an FX slot. */
  slot: number | null
  label: string | null
  /** 0 = pre, 1 = post. */
  position: number
}

export type InputBankId =
  | 'local'
  | 'aes50a'
  | 'aes50b'
  | 'card'
  | 'aux'
  | 'usb'
  | 'user'
  | 'talkback'
  | 'fx'
  | 'bus'
  | 'p16'
  | 'out'
  | 'unknown'
  | 'off'

export interface ChannelState {
  id: number
  name: string
  color: string
  sourceIndex: number
  sourceLabel: string
  sourceBank: InputBankId
  sourceNumber: number
  sourceKey: string
  fader: number
  on: boolean
  mainSt: boolean
  mainMono: boolean
  mainLevel: number
  /** Pan within the main stereo field, -100 (left) to +100 (right). */
  pan: number
  sends: SendState[]
  insert: InsertState
  /** 8-bit bitmap of DCA 1..8 membership. */
  dcaMask: number
  /** True when this strip is linked with its odd/even partner. */
  stereo?: boolean
}

export interface AuxInputState {
  id: number
  name: string
  color: string
  fader: number
  on: boolean
  mainSt: boolean
  mainMono: boolean
  mainLevel: number
  pan: number
  sends: SendState[]
  /** True when this Aux In is linked with its odd/even partner. */
  stereo?: boolean
}

export interface BusState {
  id: number
  name: string
  color: string
  fader: number
  on: boolean
  mainSt: boolean
  mainMono: boolean
  mainLevel: number
  /** Pan within the main stereo field, -100 (left) to +100 (right). */
  pan: number
  matrixSends: SendState[]
  insert: InsertState
  dcaMask: number
  /** True when this bus is linked with its odd/even partner. */
  stereo?: boolean
}

export interface DcaState {
  id: number
  name: string
  color: string
  fader: number
  on: boolean
}

export interface MatrixState {
  id: number
  name: string
  color: string
  fader: number
  on: boolean
  insert: InsertState
  /** True when this matrix is linked with its odd/even partner. */
  stereo?: boolean
}

export interface MainState {
  id: 'st' | 'm'
  name: string
  fader: number
  on: boolean
  matrixSends: SendState[]
  insert: InsertState
}

export interface FxSlotState {
  id: number
  type: string
}

export interface OutputState {
  id: number
  sourceIndex: number
  sourceLabel: string
}

export interface Snapshot {
  console: ConsoleInfo
  source: ConsoleMode
  fetchedAt: number
  channels: ChannelState[]
  /** Aux In 1–8 strips; they have their own fader, pan, sends and main route. */
  auxInputs: AuxInputState[]
  buses: BusState[]
  matrices: MatrixState[]
  mains: MainState[]
  fx: FxSlotState[]
  outputs: OutputState[]
  dcas: DcaState[]
}

export interface FlowNode {
  id: string
  label: string
  sublabel: string
  section: Section
  db: number | null
  muted: boolean
  badges: string[]
  /** DCA groups that affect this node's level. */
  dcas: number[]
  /** I/O naming key, e.g. `input:aes50a:5` or `output:local:1`. */
  ioKey?: string
  /** Default physical label, used under an edited I/O name. */
  physicalLabel?: string
  address?: string
  /** Shared by both halves of a linked stereo pair, e.g. `bus:1-2`. */
  stereoPair?: string
}

export interface DcaSummary {
  id: number
  name: string
  color: string
  fader: number
  on: boolean
  members: string[]
}

export interface FxRackEntry {
  id: number
  type: string
  /** Human-readable insertion point, or null when the slot is unrouted. */
  insertAt: string | null
}

export interface FlowEdge {
  id: string
  from: string
  to: string
  kind: EdgeKind
  level: number
  /** null means -∞ (a routed but silent connection). */
  db: number | null
}

export type MainViewMode = 'auto' | 'lcr' | 'lrm'

export interface MainView {
  mode: MainViewMode
  /** Effective representation used by this graph. */
  lcr: boolean
  /** Mono mode reported by the console. */
  deskMode: string
}

export interface FlowGraph {
  generatedAt: number
  source: ConsoleMode
  console: ConsoleInfo
  mainView: MainView
  nodes: FlowNode[]
  edges: FlowEdge[]
  dcas: DcaSummary[]
  fxRack: FxRackEntry[]
  warnings: string[]
}

export type BridgeState =
  | 'idle'
  | 'connecting'
  | 'downloading'
  | 'ready'
  | 'error'

export type ConnectionVia = 'direct' | 'proxy'

export interface BridgeStatus {
  state: BridgeState
  mode: ConsoleMode
  host?: string
  /** Where the bridge's console link comes from. */
  via?: ConnectionVia
  message: string
}

/** Public mixer-maestro health, proxied by the flow bridge. */
export interface ProxyStatus {
  reachable: boolean
  state?: 'connecting' | 'ready' | 'error' | 'offline'
  mode?: 'live' | 'demo'
  params?: number
  message?: string
  url?: string
  oscPort?: number
  error?: string
}

export interface MeterFrame {
  at: number
  channels: number[]
  /** Aux In 1–8 levels. */
  aux: number[]
  buses: number[]
  matrices: number[]
  mainL: number
  mainR: number
  /** Max of main L/R, for the combined stereo node. */
  mainSt: number
  mainM: number
  outputs: number[]
  fx: number[]
}

export type ClientMessage =
  | {
      type: 'connect'
      mode: 'live'
      host?: string
      port?: number
      via?: ConnectionVia
    }
  | { type: 'connect'; mode: 'demo' }
  | { type: 'refresh' }
  | { type: 'disconnect' }
  | { type: 'mainView'; mode: MainViewMode }
  | { type: 'metering'; enabled: boolean }

export type ServerMessage =
  | { type: 'status'; status: BridgeStatus }
  | { type: 'progress'; done: number; total: number }
  | { type: 'snapshot'; graph: FlowGraph }
  | { type: 'clear' }
  | { type: 'meter'; frame: MeterFrame }
  /** Age in milliseconds since each node was last heard. */
  | { type: 'activity'; nodes: Record<string, number> }
  | { type: 'error'; message: string }

export interface DiscoveredConsole {
  host: string
  name: string
  model: string
  firmware: string
}

export interface ScanResult {
  consoles: DiscoveredConsole[]
  networks: string[]
}
