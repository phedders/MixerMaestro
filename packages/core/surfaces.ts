/**
 * Shared surface-routing types.
 *
 * A "surface" is a physical MCU controller (X-TOUCH or X-TOUCH EXTENDER).
 * A "mode" decides which X32 channels/buses/DCAs sit under each unit and what
 * the physical buttons do. Bank state belongs to a bank group, never to a unit,
 * so two extenders can behave as one 16-channel surface while the full X-TOUCH
 * pages its DCA layer independently.
 */
function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}

export const SURFACE_MODELS = [
  'xtouch',
  'extender',
  'bcf2000',
  'bcr2000',
  'mcu',
  'hui',
  'generic',
  'generic-midi',
  'smc-mixer',
] as const
export type SurfaceModel = (typeof SURFACE_MODELS)[number]

/**
 * Wire protocol understood by a unit.
 * - `mcu`: Mackie Control / Logic Control; BCF2000 and BCR2000 use their MCU modes.
 * - `hui`: Mackie HUI/MUI mode. The channel/transport notes overlap MCU.
 * - `generic-midi`: 8 faders on CC7, 8 relative V-pot CCs 16–23, MCU-style notes.
 */
export type SurfaceProtocol = 'mcu' | 'hui' | 'generic-midi'

export type SurfaceTransportKind =
  | 'rtp'
  | 'rtpmidid'
  | 'alsa'
  | 'pipewire'
  | 'jack'
  | 'ws-bridge'
  | 'virtual'

export type SurfaceLayer =
  | 'channels'
  | 'buses'
  | 'matrices'
  | 'dcas'
  | 'mains'
  | 'custom'

export type SlotTarget =
  | { kind: 'channel'; id: number }
  | { kind: 'bus'; id: number }
  | { kind: 'matrix'; id: number }
  | { kind: 'dca'; id: number }
  | { kind: 'main'; id: 'st' | 'm' }
  | { kind: 'empty' }

export type MasterTarget =
  | SlotTarget
  | { kind: 'selected' }
  | { kind: 'none' }

export type SurfaceControl =
  | 'bank-left'
  | 'bank-right'
  | 'channel-left'
  | 'channel-right'
  | 'transport-rewind'
  | 'transport-forward'
  | 'transport-stop'
  | 'transport-play'
  | 'transport-record'
  | 'transport-loop'
  | 'flip'
  | 'global-view'
  | 'f1'
  | 'f2'
  | 'f3'
  | 'f4'
  | 'f5'
  | 'f6'
  | 'f7'
  | 'f8'

export interface SurfaceProfile {
  model: SurfaceModel
  label: string
  protocol: SurfaceProtocol
  /** Fader slots used for the bank. */
  channelFaders: number
  /** Extra master fader, not part of a bank group. */
  masterFader: boolean
  /** Total faders on the unit, including the master. */
  faders: number
  encoders: number
  scribbles: boolean
  colors: boolean
  /** Encoder deltas move the selected slot fader (encoder-only units). */
  encoderFaders?: boolean
  /** Faders accept position feedback (motorised). Default true. */
  motorFaders?: boolean
  /** Relative encoder byte layout. MCU units use twos-complement. */
  encoderRelative?: 'twos-complement' | 'signbit'
  /** Non-slot buttons the unit actually has. */
  controls: SurfaceControl[]
}

const XTOUCH_CONTROLS: SurfaceControl[] = [
  'bank-left',
  'bank-right',
  'channel-left',
  'channel-right',
  'transport-rewind',
  'transport-forward',
  'transport-stop',
  'transport-play',
  'transport-record',
  'transport-loop',
  'flip',
  'global-view',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
]

const BCR_CONTROLS: SurfaceControl[] = [
  'bank-left',
  'bank-right',
  'channel-left',
  'channel-right',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
]

const SMC_MIXER_CONTROLS: SurfaceControl[] = [
  'bank-left',
  'bank-right',
  'channel-left',
  'channel-right',
  'transport-rewind',
  'transport-forward',
  'transport-stop',
  'transport-play',
  'transport-record',
]

export const SURFACE_PROFILES: Record<SurfaceModel, SurfaceProfile> = {
  xtouch: {
    model: 'xtouch',
    label: 'X-TOUCH',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: true,
    faders: 9,
    encoders: 8,
    scribbles: true,
    colors: true,
    controls: XTOUCH_CONTROLS,
  },
  extender: {
    model: 'extender',
    label: 'X-TOUCH EXTENDER',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: true,
    colors: true,
    // Deliberately none: the extender has no bank or transport section.
    controls: [],
  },
  bcf2000: {
    model: 'bcf2000',
    label: 'BCF2000',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: false,
    colors: false,
    controls: XTOUCH_CONTROLS,
  },
  bcr2000: {
    model: 'bcr2000',
    label: 'BCR2000',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: false,
    faders: 0,
    encoders: 8,
    scribbles: false,
    colors: false,
    encoderFaders: true,
    controls: BCR_CONTROLS,
  },
  mcu: {
    model: 'mcu',
    label: 'Mackie Control (MCU)',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: true,
    faders: 9,
    encoders: 8,
    scribbles: true,
    colors: false,
    controls: XTOUCH_CONTROLS,
  },
  hui: {
    model: 'hui',
    label: 'Mackie HUI / MUI',
    protocol: 'hui',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: false,
    colors: false,
    controls: XTOUCH_CONTROLS,
  },
  generic: {
    model: 'generic',
    label: 'Generic MCU surface',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: false,
    colors: false,
    controls: [],
  },
  'generic-midi': {
    model: 'generic-midi',
    label: 'Generic MIDI controller',
    protocol: 'generic-midi',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: false,
    colors: false,
    controls: XTOUCH_CONTROLS,
  },
  'smc-mixer': {
    model: 'smc-mixer',
    label: 'M-VAVE SMC-Mixer',
    protocol: 'mcu',
    channelFaders: 8,
    masterFader: false,
    faders: 8,
    encoders: 8,
    scribbles: false,
    colors: false,
    motorFaders: false,
    encoderRelative: 'signbit',
    controls: SMC_MIXER_CONTROLS,
  },
}

export function profileFor(model: SurfaceModel): SurfaceProfile {
  return SURFACE_PROFILES[model]
}

export interface SurfaceUnitConfig {
  id: string
  model: SurfaceModel
  label?: string
  transport: SurfaceTransportKind
  /** IP address, ALSA/PipeWire port name or av-ws-bridge base URL. */
  endpoint?: string
  /** Device id for av-ws-bridge's /ws/<device> endpoint. */
  device?: string
  /** Optional av-ws-bridge WebSocket token. */
  token?: string
  /** Remote RTP-MIDI port; defaults to 5004. */
  port?: number
  /** Local RTP-MIDI control port; data uses this + 1. Defaults to 6004. */
  localPort?: number
  /** Soft takeover for non-motorised faders; defaults on when motorFaders is false. */
  softTakeover?: boolean
  /** Normalised distance at which a fader catches the current value. Default 0.02. */
  softTakeoverThreshold?: number
  /** Override the profile protocol when the unit runs a different emulation. */
  protocol?: SurfaceProtocol
}

export interface BankGroupConfig {
  id: string
  units: string[]
  layer: SurfaceLayer
  label?: string
  offset?: number
  /** How far one bank step moves. Defaults to the physical group width. */
  stride?: number
  /** Ordered layers for layer.step; defaults to only `layer`. */
  layers?: SurfaceLayer[]
  wrap?: boolean
  /** Ordered custom list used when layer is "custom". */
  items?: SlotTarget[]
  /** Preserve this group's offset when switching modes. */
  rememberOffset?: boolean
}

export interface UnitModeConfig {
  /** Bank group owning this unit's 8 channel faders. */
  group?: string
  /** Full X-TOUCH only: what the 9th fader controls. */
  masterFader?: MasterTarget
}

export type SurfaceAction =
  | { action: 'bank.step'; group: string; delta: number }
  | { action: 'bank.goto'; group: string; bank: number }
  | { action: 'layer.set'; group: string; layer: SurfaceLayer }
  | { action: 'layer.step'; group: string; delta: number }
  | { action: 'mode.activate'; mode: string }
  | { action: 'master.target'; target: MasterTarget }
  | { action: 'none' }

export interface SurfaceModeConfig {
  id: string
  name: string
  description?: string
  groups: Record<string, BankGroupConfig>
  units: Record<string, UnitModeConfig>
  /**
   * Key format is `<unitId>.<control>`, e.g. `xtouch.transport-rewind`.
   * Unbound controls do nothing.
   */
  bindings: Record<string, SurfaceAction>
}

export interface SurfaceSystemConfig {
  units: SurfaceUnitConfig[]
  modes: SurfaceModeConfig[]
  defaultMode?: string
}

export interface GroupRuntimeState {
  offset: number
  layer: SurfaceLayer
}

export interface SurfaceRuntimeState {
  modeId: string
  groups: Record<string, GroupRuntimeState>
  selected?: SlotTarget
  master?: MasterTarget
}

export interface SlotView {
  unitId: string
  /** Fader slot within this unit, 0..7. */
  index: number
  groupId: string
  target: SlotTarget
  addresses: SlotAddresses | null
}

export interface SlotAddresses {
  fader: string
  on: string
  name: string
  color?: string
  /** Meter bank/index when the unit has fixed position meters. */
  meter?: { bank: number; index: number }
}

export const LAYER_SIZE: Record<Exclude<SurfaceLayer, 'custom'>, number> = {
  channels: 32,
  buses: 16,
  matrices: 6,
  dcas: 8,
  mains: 2,
}

export function layerTarget(
  layer: Exclude<SurfaceLayer, 'custom'>,
  index: number,
): SlotTarget {
  if (index < 0 || index >= LAYER_SIZE[layer]) return { kind: 'empty' }
  switch (layer) {
    case 'channels':
      return { kind: 'channel', id: index + 1 }
    case 'buses':
      return { kind: 'bus', id: index + 1 }
    case 'matrices':
      return { kind: 'matrix', id: index + 1 }
    case 'dcas':
      return { kind: 'dca', id: index + 1 }
    case 'mains':
      return index === 0 ? { kind: 'main', id: 'st' } : { kind: 'main', id: 'm' }
  }
}

export function slotAddresses(target: SlotTarget): SlotAddresses | null {
  switch (target.kind) {
    case 'channel': {
      const base = `/ch/${pad2(target.id)}`
      return {
        fader: `${base}/mix/fader`,
        on: `${base}/mix/on`,
        name: `${base}/config/name`,
        color: `${base}/config/color`,
        meter: { bank: 4, index: target.id - 1 },
      }
    }
    case 'bus': {
      const base = `/bus/${pad2(target.id)}`
      return {
        fader: `${base}/mix/fader`,
        on: `${base}/mix/on`,
        name: `${base}/config/name`,
        color: `${base}/config/color`,
        meter: { bank: 2, index: target.id - 1 },
      }
    }
    case 'matrix': {
      const base = `/mtx/${pad2(target.id)}`
      return {
        fader: `${base}/mix/fader`,
        on: `${base}/mix/on`,
        name: `${base}/config/name`,
        color: `${base}/config/color`,
        meter: { bank: 2, index: 16 + target.id - 1 },
      }
    }
    case 'dca': {
      const base = `/dca/${target.id}`
      return {
        fader: `${base}/fader`,
        on: `${base}/on`,
        name: `${base}/config/name`,
        color: `${base}/config/color`,
      }
    }
    case 'main': {
      const base = `/main/${target.id}`
      return {
        fader: `${base}/mix/fader`,
        on: `${base}/mix/on`,
        name: `${base}/config/name`,
        meter: { bank: 2, index: target.id === 'st' ? 22 : 24 },
      }
    }
    case 'empty':
      return null
  }
}

export function slotLabel(target: SlotTarget): string {
  switch (target.kind) {
    case 'channel':
      return `Ch ${pad2(target.id)}`
    case 'bus':
      return `Bus ${pad2(target.id)}`
    case 'matrix':
      return `Mtx ${target.id}`
    case 'dca':
      return `DCA ${target.id}`
    case 'main':
      return target.id === 'st' ? 'Main L/R' : 'Main M/C'
    case 'empty':
      return ''
  }
}

export function bindingKey(unitId: string, control: SurfaceControl): string {
  return `${unitId}.${control}`
}
