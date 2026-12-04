import type { OscArgument, OscMessage } from '../../../packages/core/osc.ts'
import type { DeskIdentity } from '../../../packages/core/xremote.ts'
import type {
  DeskCallbacks,
  DeskTransport,
  QueryOptions,
} from './desk.ts'
import { xremotePlan } from './state.ts'

const CHANNEL_NAMES = [
  'Kick',
  'Snare',
  'Hi-Hat',
  'Tom 1',
  'Tom 2',
  'Tom 3',
  'OH L',
  'OH R',
  'Bass DI',
  'Bass Amp',
  'Gtr L',
  'Gtr R',
  'Keys L',
  'Keys R',
  'Piano',
  'Pad',
  'Vox 1',
  'Vox 2',
  'Vox 3',
  'Vox 4',
  'BV 1',
  'BV 2',
  'BV 3',
  'Talk',
  'Click',
  'FX 1',
  'FX 2',
  'SPX L',
  'SPX R',
  'Aux In 1',
  'Aux In 2',
  'Room',
]

const BUS_NAMES = [
  'Drums',
  'Bass',
  'Guitars',
  'Keys',
  'Vox',
  'FX',
  'Mon 1',
  'Mon 2',
  'Mon 3',
  'Mon 4',
  'Mon 5',
  'Mon 6',
  'Mon 7',
  'Mon 8',
  'Stream',
  'Broadcast',
]

const MATRIX_NAMES = ['FOH Fill', 'Delay', 'Record', 'Lobby', 'Backstage', 'Video']

const SCENE_NAMES = [
  'Opening',
  'Set 1',
  'Acoustic',
  'Full Band',
  'Interval',
  'Set 2',
  'Encore',
  'Walk Out',
  'Rehearsal',
  'Soundcheck',
]

const FX_TYPES = [
  'Hall Reverb',
  'Plate Reverb',
  'Chamber',
  'Delay',
  'Chorus',
  'Flanger',
  'Dual Comp',
  'Graphic EQ',
]

const COLORS = [0, 1, 2, 3, 4, 5, 6, 7]

export class DemoDesk implements DeskTransport {
  private readonly callbacks: DeskCallbacks
  private readonly meterBanks = new Set<number>()
  private readonly params = new Map<string, OscMessage>()
  private metersTimer: NodeJS.Timeout | null = null
  private emitTimer: NodeJS.Timeout | null = null
  private stopped = false
  private startedAt = Date.now()

  constructor(callbacks: DeskCallbacks, meterBanks: number[]) {
    this.callbacks = callbacks
    for (const bank of meterBanks) this.meterBanks.add(bank)
    this.buildParams()
  }

  async start(): Promise<DeskIdentity> {
    this.stopped = false
    this.startedAt = Date.now()
    this.callbacks.onLog?.('info', 'demo desk started')

    this.emitTimer = setTimeout(() => {
      if (this.stopped) return
      for (const message of this.params.values()) this.callbacks.onParam(message)
    }, 20)

    this.metersTimer = setInterval(() => this.emitMeters(), 40)
    return {
      name: 'XREMOTE DEMO',
      model: 'X32',
      firmware: '4.13',
      host: 'demo',
      port: 10023,
    }
  }

  send(address: string, args: OscArgument[], types?: string): void {
    if (this.stopped) return

    if (address === '/showdump') {
      const lines = [
        '/-show/showfile/show "Demo Show" 0 0 0 0 0 0 0 0 0 0 "4.13"\n',
        '/-show/showfile/scene/000 "Opening" "" %000000000 1\n',
        '/-show/showfile/scene/001 "Set 1" "" %000000000 1\n',
      ]
      for (const text of lines) {
        setTimeout(() => {
          if (!this.stopped) {
            this.callbacks.onParam({ address: 'node', args: [text], types: 's' })
          }
        }, 5).unref?.()
      }
      return
    }

    if (
      address === '/xremote' ||
      address === '/meters' ||
      address.startsWith('/meters/') ||
      address === '/batchsubscribe' ||
      address === '/formatsubscribe' ||
      address === '/renew' ||
      address === '/unsubscribe' ||
      address === '/subscribe'
    ) {
      return
    }
    if (address.startsWith('/mixer-maestro/')) return

    const message: OscMessage = { address, args: [...args], types }
    const previous = this.params.get(address)
    if (
      previous &&
      previous.args.length === message.args.length &&
      previous.args.every((value, index) => value === message.args[index])
    ) {
      return
    }

    this.params.set(address, message)
    // Echo writes like the desk's /xremote stream would.
    setTimeout(() => {
      if (!this.stopped) this.callbacks.onParam(message)
    }, 12).unref?.()
  }

  query(address: string, _options: QueryOptions = {}): Promise<OscMessage> {
    if (this.stopped) {
      return Promise.reject(new Error('demo desk is stopped'))
    }

    if (address === '/xinfo') {
      return Promise.resolve({
        address,
        args: ['192.0.2.10', 'XREMOTE DEMO', 'X32', '4.13'],
        types: 'ssss',
      })
    }

    if (address === '/status') {
      return Promise.resolve({
        address,
        args: ['active', '192.0.2.10', 'XREMOTE DEMO'],
        types: 'sss',
      })
    }

    if (address === '/fx/3/par/16') {
      return Promise.resolve({ address, args: [Number.NaN], types: 'f' })
    }

    const stored = this.params.get(address)
    if (stored) {
      return Promise.resolve({
        address: stored.address,
        args: [...stored.args],
        types: stored.types,
      })
    }

    // The real console answers a header query with its first leaf.
    const child = [...this.params.keys()].find((key) =>
      key.startsWith(`${address}/`),
    )
    if (child) {
      const message = this.params.get(child)!
      return Promise.resolve({
        address: message.address,
        args: [...message.args],
        types: message.types,
      })
    }

    if (address.endsWith('/name')) {
      return Promise.resolve({
        address,
        args: [''],
        types: 's',
      })
    }

    return Promise.reject(
      new Error(`demo desk has no value for ${address}`),
    )
  }

  queryNode(path: string, _options: QueryOptions = {}): Promise<OscMessage> {
    if (this.stopped) {
      return Promise.reject(new Error('demo desk is stopped'))
    }
    const normalized = path.replace(/^\/+/, '').replace(/\/+$/, '')
    if (!normalized) {
      return Promise.reject(new Error('/node needs a non-empty path'))
    }
    return Promise.resolve({
      // The real console uses a bare "node" reply address.
      address: 'node',
      args: [`/${normalized} 1\n`],
      types: 's',
    })
  }

  addMeterBank(bank: number): void {
    this.setMeterBanks([...this.meterBanks, bank])
  }

  setMeterBanks(banks: Iterable<number>): void {
    this.meterBanks.clear()
    for (const bank of banks) {
      if (Number.isInteger(bank) && bank >= 0 && bank <= 15) {
        this.meterBanks.add(bank)
      }
    }
  }

  stop(): void {
    this.stopped = true
    if (this.emitTimer) clearTimeout(this.emitTimer)
    if (this.metersTimer) clearInterval(this.metersTimer)
    this.emitTimer = null
    this.metersTimer = null
  }

  private buildParams(): void {
    const plan = xremotePlan()
    for (const address of plan) this.params.set(address, fallbackMessage(address))

    for (const [family, pairs] of [
      ['chlink', [7, 11, 13, 29]],
      ['buslink', [7, 9, 11, 15]],
      ['mtxlink', [1, 3, 5]],
    ] as const) {
      for (const pair of pairs) {
        this.set(`/config/${family}`, `/${pair}-${pair + 1}`, [1], 'i')
      }
    }

    for (let ch = 1; ch <= 32; ch += 1) {
      const base = `/ch/${pad2(ch)}`
      const name = CHANNEL_NAMES[ch - 1] ?? `Ch ${pad2(ch)}`
      const fader = ch <= 24 ? 0.62 + ((ch * 7) % 20) / 100 : 0.55
      const pan = ((ch * 37) % 201) - 100
      this.set(base, '/config/name', [name], 's')
      this.set(base, '/config/color', [COLORS[ch % COLORS.length]], 'i')
      this.set(base, '/config/source', [ch], 'i')
      this.set(base, '/mix/fader', [fader], 'f')
      this.set(base, '/mix/on', [ch % 13 === 0 ? 0 : 1], 'i')
      this.set(base, '/mix/st', [1], 'i')
      this.set(base, '/mix/mono', [0], 'i')
      this.set(base, '/mix/mlevel', [0.75], 'f')
      this.set(base, '/mix/pan', [pan], 'f')
      this.set(base, '/insert/on', [ch % 9 === 0 ? 1 : 0], 'i')
      this.set(base, '/insert/sel', [ch % 9 === 0 ? 1 : 0], 'i')
      this.set(base, '/insert/pos', [0], 'i')
      this.set(base, '/grp/dca', [ch <= 8 ? 1 : ch <= 16 ? 2 : 0], 'i')

      for (let bus = 1; bus <= 16; bus += 1) {
        this.set(base, `/mix/${pad2(bus)}/level`, [ch <= 8 && bus <= 6 ? 0.68 : 0.5], 'f')
        this.set(base, `/mix/${pad2(bus)}/on`, [1], 'i')
      }
    }

    for (let aux = 1; aux <= 8; aux += 1) {
      const base = `/auxin/${pad2(aux)}`
      this.set(base, '/config/name', [`Aux In ${aux}`], 's')
      this.set(base, '/config/color', [COLORS[(aux + 5) % COLORS.length]], 'i')
      this.set(base, '/mix/fader', [0.7], 'f')
      this.set(base, '/mix/on', [1], 'i')
      this.set(base, '/mix/st', [0], 'i')
      this.set(base, '/mix/mono', [0], 'i')
      this.set(base, '/mix/mlevel', [0.75], 'f')
      this.set(base, '/mix/pan', [0.5], 'f')
      this.set(base, '/insert/on', [0], 'i')
      this.set(base, '/insert/sel', [0], 'i')
      this.set(base, '/insert/pos', [0], 'i')
      for (let bus = 1; bus <= 16; bus += 1) {
        this.set(base, `/mix/${pad2(bus)}/level`, [0.5], 'f')
        this.set(base, `/mix/${pad2(bus)}/on`, [1], 'i')
      }
    }

    for (let bus = 1; bus <= 16; bus += 1) {
      const base = `/bus/${pad2(bus)}`
      this.set(base, '/config/name', [BUS_NAMES[bus - 1] ?? `Bus ${pad2(bus)}`], 's')
      this.set(base, '/config/color', [COLORS[(bus + 2) % COLORS.length]], 'i')
      this.set(base, '/mix/fader', [0.7], 'f')
      this.set(base, '/mix/on', [1], 'i')
      this.set(base, '/mix/st', [1], 'i')
      this.set(base, '/mix/mono', [0], 'i')
      this.set(base, '/mix/mlevel', [0.75], 'f')
      this.set(base, '/mix/pan', [0.5], 'f')
      this.set(base, '/insert/on', [0], 'i')
      this.set(base, '/insert/sel', [0], 'i')
      this.set(base, '/insert/pos', [0], 'i')
      this.set(base, '/grp/dca', [bus <= 6 ? 1 << (bus - 1) : 0], 'i')
      for (let matrix = 1; matrix <= 6; matrix += 1) {
        this.set(base, `/mix/${pad2(matrix)}/level`, [0.5], 'f')
        this.set(base, `/mix/${pad2(matrix)}/on`, [1], 'i')
      }
    }

    for (let matrix = 1; matrix <= 6; matrix += 1) {
      const base = `/mtx/${pad2(matrix)}`
      this.set(base, '/config/name', [MATRIX_NAMES[matrix - 1] ?? `Mtx ${matrix}`], 's')
      this.set(base, '/config/color', [COLORS[(matrix + 4) % COLORS.length]], 'i')
      this.set(base, '/mix/fader', [0.7], 'f')
      this.set(base, '/mix/on', [1], 'i')
      this.set(base, '/insert/on', [0], 'i')
      this.set(base, '/insert/sel', [0], 'i')
      this.set(base, '/insert/pos', [0], 'i')
    }

    for (const main of ['st', 'm'] as const) {
      const base = `/main/${main}`
      this.set(base, '/config/name', [main === 'st' ? 'Main L/R' : 'Main M/C'], 's')
      this.set(base, '/mix/fader', [0.75], 'f')
      this.set(base, '/mix/on', [1], 'i')
      this.set(base, '/mix/pan', [0.5], 'f')
      this.set(base, '/insert/on', [0], 'i')
      this.set(base, '/insert/sel', [0], 'i')
      this.set(base, '/insert/pos', [0], 'i')
      for (let matrix = 1; matrix <= 6; matrix += 1) {
        this.set(base, `/mix/${pad2(matrix)}/level`, [0.5], 'f')
        this.set(base, `/mix/${pad2(matrix)}/on`, [1], 'i')
      }
    }

    for (let dca = 1; dca <= 8; dca += 1) {
      const base = `/dca/${dca}`
      this.set(base, '/config/name', [`DCA ${dca}`], 's')
      this.set(base, '/config/color', [COLORS[dca % COLORS.length]], 'i')
      this.set(base, '/fader', [0.75], 'f')
      this.set(base, '/on', [1], 'i')
    }

    for (let fx = 1; fx <= 8; fx += 1) {
      this.set(`/fx/${pad2(fx)}`, '/type', [FX_TYPES[fx - 1] ?? 'Empty'], 's')
    }

    for (let out = 1; out <= 16; out += 1) {
      this.params.set(`/outputs/main/${pad2(out)}/src`, {
        address: `/outputs/main/${pad2(out)}/src`,
        args: [out],
        types: 'i',
      })
    }

    for (let scene = 0; scene < 100; scene += 1) {
      const address = `/-snap/${scene.toString().padStart(3, '0')}/name`
      const name = SCENE_NAMES[scene] ?? ''
      this.params.set(address, { address, args: [name], types: 's' })
    }

    for (const [address, value] of Object.entries({
      '/config/mono/mode': 0,
      '/config/routing/routswitch': 0,
      '/config/routing/IN/1-8': 'AN1-8',
      '/config/routing/IN/9-16': 'AN9-16',
      '/config/routing/IN/17-24': 'A1-8',
      '/config/routing/IN/25-32': 'A9-16',
      '/config/routing/IN/AUX': 'AUX1-6',
      '/config/routing/OUT/1-4': 'AN1-4',
      '/config/routing/OUT/5-8': 'AN5-8',
      '/config/routing/OUT/9-12': 'AN9-12',
      '/config/routing/OUT/13-16': 'AN13-16',
      '/config/routing/OUT/AUX': 'AUX1-6',
      '/config/routing/OUT/P16': 'P16 1-16',
      '/-stat/aes50/A': 'AR  222000',
      '/-stat/aes50/B': 'W   222200',
      '/-stat/aes50/state': 16,
    })) {
      this.params.set(address, {
        address,
        args: [value],
        types: typeof value === 'number' ? 'i' : 's',
      })
    }
  }

  private set(base: string, suffix: string, args: OscArgument[], types: string): void {
    const address = `${base}${suffix}`
    this.params.set(address, { address, args, types })
  }

  private emitMeters(): void {
    if (this.stopped) return
    const t = (Date.now() - this.startedAt) / 1000

    for (const bank of this.meterBanks) {
      let values: number[]
      if (bank === 0) {
        values = new Array(70).fill(0)
        for (let index = 0; index < 32; index += 1) values[index] = channelMeter(index, t)
      } else if (bank === 2) {
        values = new Array(25).fill(0)
        for (let index = 0; index < 16; index += 1) values[index] = busMeter(index, t)
        for (let index = 16; index < 22; index += 1) values[index] = busMeter(index, t)
        values[22] = 0.34 + Math.abs(Math.sin(t * 1.7)) * 0.18
        values[23] = 0.32 + Math.abs(Math.sin(t * 1.7 + 0.4)) * 0.18
        values[24] = 0.3 + Math.abs(Math.sin(t * 1.4)) * 0.16
      } else if (bank === 4) {
        values = new Array(56).fill(0)
        for (let index = 0; index < 32; index += 1) values[index] = channelMeter(index, t)
        for (let index = 40; index < 56; index += 1) values[index] = channelMeter(index, t)
      } else if (bank === 9) {
        values = new Array(32).fill(0)
        for (let index = 0; index < 8; index += 1) {
          const level = channelMeter(index + 24, t) * 0.8
          for (let part = 0; part < 4; part += 1) values[index * 4 + part] = level
        }
      } else {
        values = new Array(16).fill(0).map((_, index) => channelMeter(index, t))
      }

      const raw = meterBlob(values)
      this.callbacks.onMeter(bank, values, raw)
    }
  }
}

function channelMeter(index: number, t: number): number {
  const phase = index * 0.73
  const envelope = 0.5 + 0.5 * Math.abs(Math.sin(t * (0.7 + (index % 5) * 0.08) + phase))
  const level = 0.32 + envelope * 0.45
  return index % 13 === 0 ? 0.02 : level
}

function busMeter(index: number, t: number): number {
  return 0.28 + Math.abs(Math.sin(t * (1.1 + index * 0.03) + index)) * 0.42
}

function meterBlob(values: number[]): Uint8Array {
  const buffer = new Uint8Array(4 + values.length * 4)
  const view = new DataView(buffer.buffer)
  view.setUint32(0, values.length, true)
  for (let index = 0; index < values.length; index += 1) {
    view.setFloat32(4 + index * 4, values[index], true)
  }
  return buffer
}

function fallbackMessage(address: string): OscMessage {
  if (address.endsWith('/name')) {
    return { address, args: [''], types: 's' }
  }
  if (address.endsWith('/type')) {
    return { address, args: ['Empty'], types: 's' }
  }
  if (address.endsWith('/fader') || address.endsWith('/level') || address.endsWith('/pan')) {
    return { address, args: [0.75], types: 'f' }
  }
  if (address.includes('/routing/')) {
    return { address, args: [''], types: 's' }
  }
  return { address, args: [0], types: 'i' }
}

function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}
