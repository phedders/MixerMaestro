/**
 * Mixer family profiles.
 *
 * The UI and policy layer speak a small canonical X32-shaped parameter set.
 * Each mixer adapter translates between that canonical set and the native
 * transport/protocol. This keeps existing pages working while new consoles are
 * brought up incrementally.
 */
export const MIXER_IDS = ['x32', 'xair', 'wing', 'sq'] as const
export type MixerId = (typeof MIXER_IDS)[number]

export type MixerTransportKind = 'osc-udp' | 'midi-tcp'

export interface MixerCapabilities {
  names: boolean
  colors: boolean
  pan: boolean
  sends: boolean
  eq: boolean
  gate: boolean
  dynamics: boolean
  meters: boolean
  scenes: boolean
}

export interface MixerProfile {
  id: MixerId
  name: string
  manufacturer: string
  transport: MixerTransportKind
  defaultPort: number
  /** Identity query address, or null when the console has no queryable identity. */
  identityPath: string | null
  channels: number
  aux: number
  buses: number
  matrices: number
  dcas: number
  mains: number
  fx: number
  capabilities: MixerCapabilities
  /** Meter blob format used by the console. */
  meterFormat?: 'x32' | 'xair'
  /** Hardware validation state for docs and diagnostics. */
  status: 'stable' | 'experimental' | 'planned'
  notes?: string
}

export const MIXER_PROFILES: Record<MixerId, MixerProfile> = {
  x32: {
    id: 'x32',
    name: 'X32 / M32',
    manufacturer: 'Behringer / Midas',
    transport: 'osc-udp',
    defaultPort: 10023,
    identityPath: '/xinfo',
    channels: 32,
    aux: 8,
    buses: 16,
    matrices: 6,
    dcas: 8,
    mains: 2,
    fx: 8,
    capabilities: {
      names: true,
      colors: true,
      pan: true,
      sends: true,
      eq: true,
      gate: true,
      dynamics: true,
      meters: true,
      scenes: true,
    },
    status: 'stable',
  },
  xair: {
    id: 'xair',
    name: 'X-Air / XR / MR',
    manufacturer: 'Behringer / Midas',
    transport: 'osc-udp',
    defaultPort: 10024,
    identityPath: '/xinfo',
    channels: 16,
    aux: 2,
    buses: 6,
    matrices: 0,
    dcas: 4,
    mains: 2,
    fx: 4,
    capabilities: {
      names: true,
      colors: false,
      pan: true,
      sends: true,
      eq: true,
      gate: true,
      dynamics: true,
      meters: true,
      scenes: true,
    },
    meterFormat: 'xair',
    status: 'experimental',
    notes:
      'OSC bring-up for XR12/XR16/XR18/X18/MR12/MR18. Uses the XR18 maximum of 16 channels and 6 buses; smaller models leave unused strips blank. Native bus and FX indices are unpadded and translated to the canonical X32-shaped store. Bus/matrix and processor coverage needs hardware validation.',
  },
  wing: {
    id: 'wing',
    name: 'WING',
    manufacturer: 'Behringer',
    transport: 'osc-udp',
    defaultPort: 2223,
    identityPath: '/?',
    channels: 40,
    aux: 8,
    buses: 16,
    matrices: 8,
    dcas: 16,
    mains: 4,
    fx: 8,
    capabilities: {
      names: true,
      colors: true,
      pan: true,
      sends: true,
      eq: true,
      gate: true,
      dynamics: true,
      meters: false,
      scenes: true,
    },
    status: 'experimental',
    notes:
      'OSC bring-up. Native WING values are dB for levels and 1 = muted; the adapter converts to the canonical X32-shaped store. Advanced processor pages and metering remain X32-first.',
  },
  sq: {
    id: 'sq',
    name: 'SQ-5 / SQ-6 / SQ-7',
    manufacturer: 'Allen & Heath',
    transport: 'midi-tcp',
    defaultPort: 51325,
    identityPath: null,
    channels: 48,
    aux: 12,
    buses: 12,
    matrices: 3,
    dcas: 8,
    mains: 2,
    fx: 8,
    capabilities: {
      names: false,
      colors: false,
      pan: true,
      sends: true,
      eq: false,
      gate: false,
      dynamics: false,
      meters: false,
      scenes: true,
    },
    status: 'experimental',
    notes:
      'MIDI over TCP (NRPN) bring-up. Channel fader, mute and pan mappings are implemented; names, processors and metering are not exposed by this MIDI profile.',
  },
}

export function isMixerId(value: unknown): value is MixerId {
  return typeof value === 'string' && (MIXER_IDS as readonly string[]).includes(value)
}

export function parseMixerId(value: unknown, fallback: MixerId = 'x32'): MixerId {
  return isMixerId(value) ? value : fallback
}

export function profileForMixer(id: MixerId | string | undefined): MixerProfile {
  return MIXER_PROFILES[isMixerId(id) ? id : 'x32']
}
