import { dbToLevel } from '../../packages/core/level.ts'
import type {
  AuxInputState,
  BusState,
  ChannelState,
  DcaState,
  InsertState,
  MainState,
  MatrixState,
  OutputState,
  SendState,
  Snapshot,
} from '../../packages/core/types.ts'

const level = dbToLevel

function sends(
  values: Record<number, number>,
  matrix = false,
): SendState[] {
  const count = matrix ? 6 : 16
  return Array.from({ length: count }, (_, index) => {
    const target = index + 1
    const db = values[target]
    return {
      target,
      level: db === undefined ? 0 : level(db),
      on: db !== undefined,
    }
  })
}

function insert(label: string | null, slot: number | null): InsertState {
  return { on: label !== null, slot, label, position: 1 }
}

function channel(
  id: number,
  name: string,
  color: string,
  faderDb: number,
  busLevels: Record<number, number>,
  options: {
    mainSt?: boolean
    mainMono?: boolean
    mainLevelDb?: number
    dcaMask?: number
    insert?: InsertState
    pan?: number
    stereo?: boolean
  } = {},
): ChannelState {
  return {
    id,
    name,
    color,
    sourceIndex: id,
    sourceLabel: `Local ${id}`,
    sourceBank: 'local',
    sourceNumber: id,
    sourceKey: `local:${id}`,
    fader: level(faderDb),
    on: true,
    mainSt: options.mainSt ?? false,
    mainMono: options.mainMono ?? false,
    mainLevel: level(options.mainLevelDb ?? 0),
    pan: options.pan ?? 0,
    sends: sends(busLevels),
    insert: options.insert ?? insert(null, null),
    dcaMask: options.dcaMask ?? 0,
    stereo: options.stereo ?? false,
  }
}

const DEMO_CHANNELS: ChannelState[] = [
  channel(1, 'Kick', '#f2b544', -3, { 1: -6 }, { dcaMask: 0b00000001, pan: 0 }),
  channel(2, 'Snare', '#f28b44', -4, { 1: -8 }, { dcaMask: 0b00000001 }),
  channel(3, 'Bass', '#8fd14f', -5, { 2: -8 }, { dcaMask: 0b00000010 }),
  channel(4, 'Keys', '#b08cf0', -10, { 2: -12 }, { dcaMask: 0b00000010 }),
  channel(5, 'Gtr L', '#57c7d4', -8, { 2: -10 }, { dcaMask: 0b00000010, pan: -100, stereo: true }),
  channel(6, 'Gtr R', '#57c7d4', -9, { 2: -10 }, { dcaMask: 0b00000010, pan: 100, stereo: true }),
  channel(7, 'Vox 1', '#f06c9b', -6, { 3: -4 }, { dcaMask: 0b00000100 }),
  channel(8, 'Vox 2', '#f06c9b', -6, { 3: -5 }, { dcaMask: 0b00000100 }),
]

function bus(
  id: number,
  name: string,
  color: string,
  faderDb: number,
  matrixLevels: Record<number, number>,
  options: {
    mainMono?: boolean
    dcaMask?: number
    insert?: InsertState
    pan?: number
    stereo?: boolean
  } = {},
): BusState {
  return {
    id,
    name,
    color,
    fader: level(faderDb),
    on: true,
    mainSt: true,
    mainMono: options.mainMono ?? false,
    mainLevel: level(0),
    pan: options.pan ?? 0,
    matrixSends: sends(matrixLevels, true),
    insert: options.insert ?? insert(null, null),
    dcaMask: options.dcaMask ?? 0,
    stereo: options.stereo ?? false,
  }
}

const DEMO_BUSES: BusState[] = [
  bus(1, 'Drums', '#f2b544', -2, { 1: -6 }, {
    dcaMask: 0b00000001,
    insert: insert('FX 2 L', 2),
    pan: -60,
    stereo: true,
  }),
  bus(2, 'Inst', '#57c7d4', -3, { 1: -6 }, { dcaMask: 0b00000010, pan: 60, stereo: true }),
  bus(3, 'Vox', '#f06c9b', -1, { 1: -6, 2: -10 }, {
    mainMono: true,
    dcaMask: 0b00000100,
    insert: insert('FX 1 L', 1),
  }),
]

function matrix(
  id: number,
  name: string,
  color: string,
  faderDb: number,
  stereo = false,
): MatrixState {
  return {
    id,
    name,
    color,
    fader: level(faderDb),
    on: true,
    insert: insert(null, null),
    stereo,
  }
}

const DEMO_MATRICES: MatrixState[] = [
  matrix(1, 'Zones', '#b08cf0', -4, true),
  matrix(2, 'Broadcast', '#57c7d4', -8, true),
]

function main(
  id: 'st' | 'm',
  name: string,
  faderDb: number,
  matrixLevels: Record<number, number>,
): MainState {
  return {
    id,
    name,
    fader: level(faderDb),
    on: true,
    matrixSends: sends(matrixLevels, true),
    insert: insert(null, null),
  }
}

const DEMO_MAINS: MainState[] = [
  main('st', 'Main L/R', 0, { 2: -10 }),
  main('m', 'Main M/C', -3, {}),
]

const DEMO_DCAS: DcaState[] = [
  { id: 1, name: 'Drums', color: '#f2b544', fader: level(0), on: true },
  { id: 2, name: 'Band', color: '#57c7d4', fader: level(-1), on: true },
  { id: 3, name: 'Vocals', color: '#f06c9b', fader: level(-2), on: true },
]

const OUTPUT_SOURCES: Record<number, number> = {
  1: 1,
  2: 2,
  3: 4,
  4: 5,
  5: 20,
  6: 21,
  7: 6,
  8: 0,
}

const OUTPUT_LABELS: Record<number, string> = {
  1: 'Main L',
  2: 'Main R',
  3: 'MixBus 01',
  4: 'MixBus 02',
  5: 'Matrix 1',
  6: 'Matrix 2',
  7: 'MixBus 03',
  8: 'OFF',
}

const DEMO_OUTPUTS: OutputState[] = Array.from({ length: 16 }, (_, index) => {
  const id = index + 1
  const sourceIndex = OUTPUT_SOURCES[id] ?? 0
  return { id, sourceIndex, sourceLabel: OUTPUT_LABELS[id] ?? 'OFF' }
})

const DEMO_AUX_INPUTS: AuxInputState[] = [
  {
    id: 1,
    name: 'Chromecast',
    color: '#57c7d4',
    fader: level(0),
    on: true,
    mainSt: false,
    mainMono: false,
    mainLevel: 0,
    pan: 0,
    sends: sends({ 1: 0, 5: -6 }),
    stereo: true,
  },
  {
    id: 2,
    name: 'Video Mix',
    color: '#b08cf0',
    fader: level(0),
    on: true,
    mainSt: false,
    mainMono: false,
    mainLevel: 0,
    pan: 0,
    sends: sends({ 5: 0, 6: -8 }),
    stereo: true,
  },
  {
    id: 3,
    name: 'Proj PC',
    color: '#f2b544',
    fader: level(0),
    on: true,
    mainSt: false,
    mainMono: false,
    mainLevel: 0,
    pan: 0,
    sends: sends({ 7: 0 }),
    stereo: true,
  },
  {
    id: 4,
    name: 'Aux 4',
    color: '#8c9ca3',
    fader: level(0),
    on: true,
    mainSt: false,
    mainMono: false,
    mainLevel: 0,
    pan: 0,
    sends: sends({}),
    stereo: true,
  },
]

export function demoSnapshot(): Snapshot {
  return {
    console: {
      name: 'Demo X32',
      model: 'X32',
      firmware: '4.06',
      port: 10023,
      monoMode: 'LR+M',
      routingMode: 'REC',
      globals: [
        { label: 'Input 1-8', value: 'AN1-8' },
        { label: 'Input 9-16', value: 'AN9-16' },
        { label: 'Input 17-24', value: 'AN17-24' },
        { label: 'Input 25-32', value: 'AN25-32' },
        { label: 'Aux inputs', value: 'AuxIn1-4' },
      ],
    },
    source: 'demo',
    fetchedAt: Date.now(),
    channels: structuredClone(DEMO_CHANNELS),
    auxInputs: structuredClone(DEMO_AUX_INPUTS),
    buses: structuredClone(DEMO_BUSES),
    matrices: structuredClone(DEMO_MATRICES),
    mains: structuredClone(DEMO_MAINS),
    fx: [
      { id: 1, type: 'Hall Reverb' },
      { id: 2, type: 'Bus Compressor' },
      { id: 3, type: 'Plate Reverb' },
    ],
    outputs: structuredClone(DEMO_OUTPUTS),
    dcas: structuredClone(DEMO_DCAS),
  }
}
