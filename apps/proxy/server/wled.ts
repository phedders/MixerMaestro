import dgram from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { levelToDb } from '../../../packages/core/level.ts'
import type { MixerProfile } from '../../../packages/core/mixers.ts'
import {
  applyMeterPacket,
  createMeterState,
  type MeterState,
} from '../../../packages/core/x32/meters.ts'

export type WledProtocol = 'drgb' | 'dnrgb' | 'ddp' | 'e131' | 'artnet'
export type WledSourceKind = 'channel' | 'bus' | 'main' | 'fx'
export type WledStyle = 'bar' | 'solid' | 'dot'
export type WledSelection = 'priority' | 'loudest'

export interface WledSource {
  kind: WledSourceKind
  /** 1-based for channel/bus/fx; 0=L, 1=R, 2=ST, 3=M for main. */
  index: number
}

export interface WledConfig {
  enabled: boolean
  protocol: WledProtocol
  host: string
  port: number
  leds: number
  sources: WledSource[]
  selection: WledSelection
  thresholdDb: number
  minDb: number
  maxDb: number
  style: WledStyle
  gradient: string[]
  gamma: number
  fps: number
  reverse: boolean
  timeout: number
  universe: number
}

export interface WledStatus {
  enabled: boolean
  protocol: WledProtocol
  activeSource: string
  level: number
  levelDb: number
  lastSentAt: number | null
  lastError: string | null
  sentPackets: number
  requiredBanks: number[]
  limits: {
    channels: number
    buses: number
    fx: number
    mains: number
  }
}

export interface WledOutputOptions {
  profile: MixerProfile
  onLog?(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

const PROTOCOLS: WledProtocol[] = ['drgb', 'dnrgb', 'ddp', 'e131', 'artnet']
const KINDS: WledSourceKind[] = ['channel', 'bus', 'main', 'fx']
const STYLES: WledStyle[] = ['bar', 'solid', 'dot']
const SELECTIONS: WledSelection[] = ['priority', 'loudest']
const DEFAULT_GRADIENT = ['#00d26a', '#ffd166', '#ff4d4d']
const E131_PORT = 5568
const ARTNET_PORT = 6454
const DDP_PORT = 4048
const UDP_REALTIME_PORT = 21324
const E131_CID = randomBytes(16)

type Rgb = [number, number, number]

export function defaultWledConfig(): WledConfig {
  return {
    enabled: false,
    protocol: 'drgb',
    host: '',
    port: UDP_REALTIME_PORT,
    leds: 60,
    sources: [{ kind: 'channel', index: 1 }],
    selection: 'priority',
    thresholdDb: -50,
    minDb: -60,
    maxDb: 0,
    style: 'bar',
    gradient: [...DEFAULT_GRADIENT],
    gamma: 2.2,
    fps: 30,
    reverse: false,
    timeout: 2,
    universe: 1,
  }
}

export function normalizeWledConfig(value: unknown): WledConfig {
  const base = defaultWledConfig()
  if (!isRecord(value)) return base

  const protocol = oneOf(value.protocol, PROTOCOLS, base.protocol)
  const config: WledConfig = {
    enabled: value.enabled === true,
    protocol,
    host: typeof value.host === 'string' ? value.host.trim() : base.host,
    port:
      integer(value.port, 1, 65535) ??
      defaultPort(protocol),
    leds: integer(value.leds, 1, 2000) ?? base.leds,
    sources: parseSources(value.sources),
    selection: oneOf(value.selection, SELECTIONS, base.selection),
    thresholdDb: finite(value.thresholdDb, -120, 20, base.thresholdDb),
    minDb: finite(value.minDb, -120, 20, base.minDb),
    maxDb: finite(value.maxDb, -120, 20, base.maxDb),
    style: oneOf(value.style, STYLES, base.style),
    gradient: parseGradient(value.gradient),
    gamma: finite(value.gamma, 0.5, 4, base.gamma),
    fps: integer(value.fps, 1, 60) ?? base.fps,
    reverse: value.reverse === true,
    timeout: integer(value.timeout, 1, 255) ?? base.timeout,
    universe: integer(value.universe, 1, 63999) ?? base.universe,
  }

  if (config.sources.length === 0) config.sources = base.sources
  if (config.minDb >= config.maxDb) {
    config.minDb = base.minDb
    config.maxDb = base.maxDb
  }
  if (config.port === 0) config.port = defaultPort(config.protocol)
  if (config.enabled && config.protocol !== 'e131' && !config.host) {
    throw new Error('WLED host is required for DRGB/DNRGB, DDP and Art-Net')
  }
  return config
}

export class WledOutput {
  private config: WledConfig
  private readonly options: WledOutputOptions
  private readonly meter: MeterState = createMeterState()
  private socket: dgram.Socket | null = null
  private timer: NodeJS.Timeout | null = null
  private lastMeterAt = 0
  private lastTick = 0
  private lastSentAt: number | null = null
  private lastError: string | null = null
  private lastErrorAt = 0
  private sentPackets = 0
  private display = 0
  private peak = 0
  private activeSource = '—'
  private activeDb = -Infinity
  private testUntil = 0
  private testPhase = 0
  private sequence = 0
  private ddpSequence = 0
  private palette: Rgb[] = []

  constructor(config: WledConfig, options: WledOutputOptions) {
    this.config = normalizeWledConfig(config)
    this.options = options
    this.palette = parsePalette(this.config.gradient)
  }

  get current(): WledConfig {
    return { ...this.config, sources: this.config.sources.map((s) => ({ ...s })) }
  }

  configValue(): WledConfig {
    return this.current
  }

  start(force = false): void {
    if ((!this.config.enabled && !force) || this.timer) return
    this.ensureSocket()
    const interval = Math.max(50, Math.round(1000 / this.config.fps))
    this.timer = setInterval(() => this.tick(), interval)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.socket?.close()
    this.socket = null
  }

  setConfig(value: WledConfig): WledConfig {
    this.stop()
    this.config = normalizeWledConfig(value)
    this.palette = parsePalette(this.config.gradient)
    this.start()
    return this.current
  }

  update(bank: number, values: number[]): void {
    if (!this.config.enabled) return
    if (applyMeterPacket(this.meter, `/meters/${bank}`, values)) {
      this.lastMeterAt = Date.now()
    }
  }

  requiredBanks(): number[] {
    if (!this.config.enabled) return []
    const banks = new Set<number>()
    for (const source of this.config.sources) {
      if (source.kind === 'channel') banks.add(4)
      else if (source.kind === 'fx') banks.add(9)
      else banks.add(2)
    }
    return [...banks].sort((a, b) => a - b)
  }

  test(): void {
    this.testUntil = Date.now() + 2500
    this.testPhase = 0
    this.start(true)
  }

  status(): WledStatus {
    return {
      enabled: this.config.enabled,
      protocol: this.config.protocol,
      activeSource: this.activeSource,
      level: this.display,
      levelDb: this.activeDb,
      lastSentAt: this.lastSentAt,
      lastError: this.lastError,
      sentPackets: this.sentPackets,
      requiredBanks: this.requiredBanks(),
      limits: {
        channels: this.options.profile.channels,
        buses: this.options.profile.buses,
        fx: this.options.profile.fx,
        mains: this.options.profile.mains > 0 ? 4 : 1,
      },
    }
  }

  private tick(): void {
    const now = Date.now()
    if (!this.config.enabled && now >= this.testUntil) {
      this.stop()
      return
    }
    const dt = this.lastTick ? Math.min(0.2, (now - this.lastTick) / 1000) : 0
    this.lastTick = now

    let target = 0
    if (now < this.testUntil) {
      this.testPhase += 0.15
      target = 0.55 + 0.45 * Math.sin(this.testPhase)
      this.activeSource = 'Test pattern'
      this.activeDb = levelToDb(target)
    } else {
      const picked = this.pickSource(now)
      target = picked.norm
      this.activeSource = picked.label
      this.activeDb = picked.db
    }

    const release = 0.9
    this.display =
      target >= this.display
        ? target
        : Math.max(target, this.display - release * dt)
    this.peak =
      this.display >= this.peak
        ? this.display
        : Math.max(this.display, this.peak - 0.22 * dt)

    const shown = Math.pow(
      Math.max(0, Math.min(1, this.display)),
      1 / this.config.gamma,
    )
    const peakShown = Math.pow(
      Math.max(0, Math.min(1, this.peak)),
      1 / this.config.gamma,
    )
    const pixels = this.render(shown, peakShown)
    this.sendPixels(pixels)
  }

  private pickSource(now: number): {
    label: string
    db: number
    norm: number
  } {
    const fresh = now - this.lastMeterAt < 2500
    let first: { label: string; db: number; norm: number } | null = null
    let best: { label: string; db: number; norm: number } | null = null

    for (const source of this.config.sources) {
      const level = fresh ? this.levelFor(source) : 0
      const db = level <= 0 ? -Infinity : levelToDb(level)
      const norm =
        Number.isFinite(db)
          ? Math.max(
              0,
              Math.min(
                1,
                (db - this.config.minDb) / (this.config.maxDb - this.config.minDb),
              ),
            )
          : 0
      const candidate = { label: sourceLabel(source), db, norm }
      if (!first) first = candidate
      if (!best || norm > best.norm) best = candidate
      if (this.config.selection === 'priority' && db >= this.config.thresholdDb) {
        return candidate
      }
    }

    if (this.config.selection === 'loudest') return best ?? { label: '—', db: -Infinity, norm: 0 }
    return first ?? { label: '—', db: -Infinity, norm: 0 }
  }

  private levelFor(source: WledSource): number {
    switch (source.kind) {
      case 'channel':
        return this.meter.channels[source.index - 1] ?? 0
      case 'bus':
        return this.meter.buses[source.index - 1] ?? 0
      case 'fx':
        return this.meter.fx[source.index - 1] ?? 0
      case 'main':
        if (source.index === 0) return this.meter.mainL
        if (source.index === 1) return this.meter.mainR
        if (source.index === 2) return this.meter.mainSt
        return this.meter.mainM
    }
  }

  private render(level: number, peak: number): Uint8Array {
    const leds = this.config.leds
    const pixels = new Uint8Array(leds * 3)
    if (leds <= 0) return pixels

    if (level <= 0.001) return pixels

    if (this.config.style === 'solid') {
      const color = this.colorAt(level)
      const scale = Math.max(0, Math.min(1, level))
      const scaled: Rgb = [
        Math.round(color[0] * scale),
        Math.round(color[1] * scale),
        Math.round(color[2] * scale),
      ]
      for (let index = 0; index < leds; index += 1) {
        writePixel(pixels, index, scaled)
      }
    } else if (this.config.style === 'dot') {
      const index = Math.min(leds - 1, Math.max(0, Math.round(level * (leds - 1))))
      writePixel(pixels, index, this.colorAt(level))
      if (peak > level + 0.02) {
        writePixel(
          pixels,
          Math.min(leds - 1, Math.max(0, Math.round(peak * (leds - 1)))),
          [255, 255, 255],
        )
      }
    } else {
      const lit = Math.min(leds, Math.max(0, Math.round(level * leds)))
      for (let index = 0; index < lit; index += 1) {
        writePixel(pixels, index, this.colorAt(index / Math.max(1, leds - 1)))
      }
      if (peak > level + 0.02) {
        writePixel(
          pixels,
          Math.min(leds - 1, Math.max(0, Math.round(peak * (leds - 1)))),
          [255, 255, 255],
        )
      }
    }

    if (this.config.reverse) reversePixels(pixels)
    return pixels
  }

  private colorAt(position: number): Rgb {
    const palette = this.palette.length ? this.palette : parsePalette(DEFAULT_GRADIENT)
    if (palette.length === 1) return palette[0]
    const t = Math.max(0, Math.min(1, position))
    const scaled = t * (palette.length - 1)
    const left = palette[Math.floor(scaled)]
    const right = palette[Math.min(palette.length - 1, Math.ceil(scaled))]
    const mix = scaled - Math.floor(scaled)
    return [
      Math.round(left[0] + (right[0] - left[0]) * mix),
      Math.round(left[1] + (right[1] - left[1]) * mix),
      Math.round(left[2] + (right[2] - left[2]) * mix),
    ]
  }

  private ensureSocket(): void {
    if (this.socket) return
    const host = this.config.protocol === 'e131' ? '239.255.0.1' : this.config.host
    const family = host && isIPv6(host) ? 'udp6' : 'udp4'
    const socket = dgram.createSocket(family)
    socket.on('error', (error) => this.fail(error.message))
    if (family === 'udp4') {
      try {
        socket.setMulticastTTL(1)
      } catch {
        // Some platforms do not allow TTL changes on unconnected sockets.
      }
    }
    this.socket = socket
  }

  private sendPixels(pixels: Uint8Array): void {
    if (!this.config.enabled && Date.now() >= this.testUntil) return
    if (this.config.protocol !== 'e131' && !this.config.host) {
      this.fail('WLED host is not configured')
      return
    }
    this.ensureSocket()
    if (!this.socket) return
    const port = this.config.port || defaultPort(this.config.protocol)

    switch (this.config.protocol) {
      case 'drgb':
        if (this.config.leds > 490) this.sendDnrgb(pixels, port)
        else this.sendDrgb(pixels, port)
        break
      case 'dnrgb':
        this.sendDnrgb(pixels, port)
        break
      case 'ddp':
        this.sendDdp(pixels, DDP_PORT)
        break
      case 'e131':
        this.sendE131(pixels, E131_PORT)
        break
      case 'artnet':
        this.sendArtNet(pixels, ARTNET_PORT)
        break
    }
    this.lastSentAt = Date.now()
  }

  private sendDrgb(pixels: Uint8Array, port: number): void {
    for (const packet of encodeDrgb(pixels, this.config.timeout)) {
      this.send(packet, this.config.host, port)
    }
  }

  private sendDnrgb(pixels: Uint8Array, port: number): void {
    for (const packet of encodeDnrgb(pixels, this.config.timeout)) {
      this.send(packet, this.config.host, port)
    }
  }

  private sendDdp(pixels: Uint8Array, port: number): void {
    const encoded = encodeDdp(pixels, this.ddpSequence)
    this.ddpSequence = encoded.sequence
    for (const packet of encoded.packets) {
      this.send(packet, this.config.host, port)
    }
  }

  private sendE131(pixels: Uint8Array, port: number): void {
    const encoded = encodeE131(pixels, this.config.universe, this.sequence)
    this.sequence = encoded.sequence
    for (const packet of encoded.packets) {
      const universe = encoded.universes.shift() ?? this.config.universe
      const address = `239.255.${(universe >> 8) & 0xff}.${universe & 0xff}`
      this.send(packet, address, port || E131_PORT)
    }
  }

  private sendArtNet(pixels: Uint8Array, port: number): void {
    const encoded = encodeArtNet(pixels, this.config.universe, this.sequence)
    this.sequence = encoded.sequence
    for (const packet of encoded.packets) {
      this.send(packet, this.config.host, port || ARTNET_PORT)
    }
  }

  private send(packet: Buffer, host: string, port: number): void {
    const socket = this.socket
    if (!socket) return
    socket.send(packet, port, host, (error) => {
      if (error) this.fail(error.message)
      else this.sentPackets += 1
    })
  }

  private fail(message: string): void {
    const now = Date.now()
    this.lastError = message
    if (now - this.lastErrorAt > 5000) {
      this.lastErrorAt = now
      this.options.onLog?.('warn', `WLED output: ${message}`)
    }
  }
}

export function encodeDrgb(pixels: Uint8Array, timeout: number): Buffer[] {
  const packet = Buffer.alloc(2 + pixels.length)
  packet[0] = 2
  packet[1] = timeout
  packet.set(pixels, 2)
  return [packet]
}

export function encodeDnrgb(pixels: Uint8Array, timeout: number): Buffer[] {
  const leds = Math.floor(pixels.length / 3)
  const chunk = 480
  const packets: Buffer[] = []
  for (let start = 0; start < leds; start += chunk) {
    const count = Math.min(chunk, leds - start)
    const packet = Buffer.alloc(4 + count * 3)
    packet[0] = 4
    packet[1] = timeout
    packet.writeUInt16BE(start, 2)
    packet.set(pixels.subarray(start * 3, (start + count) * 3), 4)
    packets.push(packet)
  }
  return packets
}

export function encodeDdp(
  pixels: Uint8Array,
  sequenceStart: number,
): { packets: Buffer[]; sequence: number } {
  const leds = Math.floor(pixels.length / 3)
  const chunk = 480
  const packets: Buffer[] = []
  let sequence = sequenceStart
  for (let start = 0; start < leds; start += chunk) {
    const count = Math.min(chunk, leds - start)
    const data = pixels.subarray(start * 3, (start + count) * 3)
    const packet = Buffer.alloc(10 + data.length)
    packet[0] = 0x40
    packet[1] = sequence++ & 0xff
    packet[2] = 0x0b
    packet[3] = 1
    packet.writeUInt32BE(start * 3, 4)
    packet.writeUInt16BE(data.length, 8)
    packet.set(data, 10)
    packets.push(packet)
  }
  return { packets, sequence: sequence & 0xff }
}

export function encodeE131(
  pixels: Uint8Array,
  universeStart: number,
  sequenceStart: number,
): { packets: Buffer[]; universes: number[]; sequence: number } {
  const leds = Math.floor(pixels.length / 3)
  const chunk = 170
  const packets: Buffer[] = []
  const universes: number[] = []
  let universe = universeStart
  let sequence = sequenceStart
  for (let start = 0; start < leds; start += chunk) {
    const count = Math.min(chunk, leds - start)
    const packet = Buffer.alloc(638)
    packet.writeUInt16BE(16, 0)
    packet.writeUInt16BE(0, 2)
    packet.write('ASC-E1.17\0\0\0', 4, 'latin1')
    packet.writeUInt16BE(0x7000 | (638 - 16), 16)
    packet.writeUInt32BE(4, 18)
    E131_CID.copy(packet, 22)
    packet.writeUInt16BE(0x7258, 38)
    packet.writeUInt32BE(2, 40)
    packet.write('Mixer Maestro', 44, 64, 'latin1')
    packet[108] = 100
    packet.writeUInt16BE(0, 109)
    packet[111] = sequence++ & 0xff
    packet[112] = 0
    packet.writeUInt16BE(universe, 113)
    packet.writeUInt16BE(0x720b, 115)
    packet[117] = 2
    packet[118] = 0xa1
    packet.writeUInt16BE(0, 119)
    packet.writeUInt16BE(1, 121)
    packet.writeUInt16BE(513, 123)
    packet[125] = 0
    packet.set(pixels.subarray(start * 3, (start + count) * 3), 126)
    packets.push(packet)
    universes.push(universe)
    universe += 1
  }
  return { packets, universes, sequence: sequence & 0xff }
}

export function encodeArtNet(
  pixels: Uint8Array,
  universeStart: number,
  sequenceStart: number,
): { packets: Buffer[]; sequence: number } {
  const leds = Math.floor(pixels.length / 3)
  const chunk = 170
  const packets: Buffer[] = []
  let universe = universeStart
  let sequence = sequenceStart
  for (let start = 0; start < leds; start += chunk) {
    const count = Math.min(chunk, leds - start)
    const data = pixels.subarray(start * 3, (start + count) * 3)
    const packet = Buffer.alloc(18 + data.length)
    packet.write('Art-Net\0', 0, 'latin1')
    packet.writeUInt16LE(0x5000, 8)
    packet.writeUInt16BE(14, 10)
    packet[12] = sequence++ & 0xff
    packet[13] = 0
    const zero = universe - 1
    packet[14] = zero & 0x0f
    packet[15] = (zero >> 4) & 0x7f
    packet.writeUInt16BE(data.length, 16)
    packet.set(data, 18)
    packets.push(packet)
    universe += 1
  }
  return { packets, sequence: sequence & 0xff }
}

function sourceLabel(source: WledSource): string {
  if (source.kind === 'main') {
    return ['Main L', 'Main R', 'Main ST', 'Main M'][source.index] ?? 'Main'
  }
  const name =
    source.kind === 'channel'
      ? 'Ch'
      : source.kind === 'bus'
        ? 'Bus'
        : 'FX'
  return `${name} ${String(source.index).padStart(2, '0')}`
}

function writePixel(target: Uint8Array, index: number, color: Rgb): void {
  const offset = index * 3
  if (offset + 2 >= target.length) return
  target[offset] = color[0]
  target[offset + 1] = color[1]
  target[offset + 2] = color[2]
}

function reversePixels(pixels: Uint8Array): void {
  const leds = Math.floor(pixels.length / 3)
  for (let left = 0; left < Math.floor(leds / 2); left += 1) {
    const right = leds - 1 - left
    for (let channel = 0; channel < 3; channel += 1) {
      const a = left * 3 + channel
      const b = right * 3 + channel
      const value = pixels[a]
      pixels[a] = pixels[b]
      pixels[b] = value
    }
  }
}

function parseGradient(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_GRADIENT]
  const colors = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => /^#[0-9a-f]{3,8}$/i.test(entry))
  return colors.length > 0 ? colors : [...DEFAULT_GRADIENT]
}

function parsePalette(value: string[]): Rgb[] {
  return value.map(parseColor).filter((color): color is Rgb => color !== null)
}

function parseColor(value: string): Rgb | null {
  const hex = value.replace(/^#/, '')
  if (hex.length === 3) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ]
  }
  if (hex.length >= 6) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ]
  }
  return null
}

function parseSources(value: unknown): WledSource[] {
  if (!Array.isArray(value)) return [{ kind: 'channel', index: 1 }]
  const out: WledSource[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const kind = oneOf(entry.kind, KINDS, 'channel')
    const max = kind === 'main' ? 3 : kind === 'channel' ? 32 : kind === 'bus' ? 16 : 8
    const index = integer(entry.index, 0, max) ?? 1
    if (kind !== 'main' && index === 0) continue
    out.push({ kind, index })
  }
  return out
}

function defaultPort(protocol: WledProtocol): number {
  switch (protocol) {
    case 'ddp':
      return DDP_PORT
    case 'e131':
      return E131_PORT
    case 'artnet':
      return ARTNET_PORT
    default:
      return UDP_REALTIME_PORT
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integer(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null
}

function finite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback
}

function oneOf<T extends string>(value: unknown, values: T[], fallback: T): T {
  return typeof value === 'string' && (values as string[]).includes(value)
    ? (value as T)
    : fallback
}
