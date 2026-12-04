import dgram from 'node:dgram'
import { isIPv6 } from 'node:net'
import {
  decodePacket,
  encodeMessage,
  type OscArgument,
  type OscMessage,
} from '../../../packages/core/osc.ts'
import type { DeskIdentity } from '../../../packages/core/xremote.ts'
import { parseIdentity, type ConsoleIdentity } from '../../../packages/core/x32/identity.ts'
import {
  decodeMeterBlob,
  decodeXAirMeterBlob,
} from '../../../packages/core/x32/meters.ts'

export interface DeskOptions {
  host: string
  port: number
  xremoteIntervalMs: number
  meterIntervalMs: number
  meterBanks: number[]
  /** Identity query path; defaults to the X32 `/xinfo`. */
  identityPath?: string
  /** Console-specific identity parser. */
  parseIdentity?: (args: OscArgument[]) => ConsoleIdentity
  /** Subscription/keepalive path for this console's OSC dialect. */
  subscriptionPath?: (localPort: number) => string
  /** Health-check path; defaults to `/xinfo`. */
  healthPath?: string
  /** Disable X32-style `/meters` handling for consoles without it. */
  supportsMeters?: boolean
  /** Meter blob format; defaults to the X32 float layout. */
  meterFormat?: 'x32' | 'xair'
}

export interface DeskCallbacks {
  onParam(message: OscMessage): void
  onMeter(bank: number, values: number[], raw: Uint8Array): void
  onFatal(message: string): void
  onLog?(level: 'debug' | 'info' | 'warn', message: string): void
}

export interface QueryOptions {
  args?: OscArgument[]
  types?: string
  timeoutMs?: number
}

export interface DeskTransport {
  start(): Promise<DeskIdentity>
  send(address: string, args: OscArgument[], types?: string): void
  query(address: string, options?: QueryOptions): Promise<OscMessage>
  /** X32 `/node` text query, serialized so replies cannot be mismatched. */
  queryNode(path: string, options?: QueryOptions): Promise<OscMessage>
  addMeterBank(bank: number): void
  /** Replace the set of meter banks the desk should stream. */
  setMeterBanks(banks: Iterable<number>): void
  stop(): void
}

interface Waiter {
  resolve(message: OscMessage): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface NodeWaiter extends Waiter {
  path: string
}

const DEFAULT_QUERY_TIMEOUT_MS = 900
const HEALTH_INTERVAL_MS = 10_000
const HEALTH_FAILURES = 3

/**
 * One UDP connection to the console. The X32 allows four /xremote
 * subscriptions; the proxy is deliberately the only one so it can fan the
 * stream out to any number of downstream clients.
 */
export class Desk implements DeskTransport {
  readonly host: string
  readonly port: number

  private readonly callbacks: DeskCallbacks
  private readonly options: DeskOptions
  private socket: dgram.Socket | null = null
  private readonly pending = new Map<string, Waiter[]>()
  private readonly meterBanks = new Set<number>()
  private readonly nodeWaiters = new Set<NodeWaiter>()
  private keepaliveTimer: NodeJS.Timeout | null = null
  private meterTimer: NodeJS.Timeout | null = null
  private healthTimer: NodeJS.Timeout | null = null
  private healthFailures = 0
  private localPort = 0
  private closed = false
  private failed = false
  private started = false

  constructor(options: DeskOptions, callbacks: DeskCallbacks) {
    this.options = options
    this.callbacks = callbacks
    this.host = options.host
    this.port = options.port
    for (const bank of options.meterBanks) this.meterBanks.add(bank)
  }

  async start(): Promise<DeskIdentity> {
    if (this.socket) throw new Error('desk connection already started')

    const socket = dgram.createSocket(isIPv6(this.host) ? 'udp6' : 'udp4')
    this.socket = socket
    socket.on('message', (data) => this.onMessage(data))
    socket.on('error', (error) => {
      this.fail(`UDP error talking to the desk: ${error.message}`)
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        reject(
          new Error(
            `cannot open a UDP socket for the desk: ${error.message}`,
          ),
        )
      }
      socket.once('error', onError)
      socket.bind(0, () => {
        socket.off('error', onError)
        this.localPort = (socket.address() as { port: number }).port
        resolve()
      })
    })

    let identity: DeskIdentity | null = null
    let lastError: Error | null = null

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const message = await this.query(this.options.identityPath ?? '/xinfo', {
          timeoutMs: 1200,
        })
        const parsed = this.options.parseIdentity
          ? this.options.parseIdentity(message.args)
          : parseIdentity(message.args)
        identity = {
          ...parsed,
          host: this.host,
          port: this.port,
        }
        break
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await delay(250)
      }
    }

    if (!identity) {
      this.stop()
      throw new Error(
        `No /xinfo reply from ${this.host}:${this.port}. Check the desk address and that UDP ${this.port} is reachable.` +
          (lastError ? ` (${lastError.message})` : ''),
      )
    }

    this.started = true
    this.startTimers()
    return identity
  }

  send(address: string, args: OscArgument[], types?: string): void {
    const socket = this.socket
    if (!socket || this.closed) throw new Error('desk connection is closed')

    let packet: Uint8Array
    try {
      packet = encodeMessage({ address, args, types })
    } catch (error) {
      throw new Error(
        `cannot encode ${address}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    socket.send(packet, this.port, this.host, (error) => {
      if (error) {
        this.callbacks.onLog?.(
          'warn',
          `send to desk failed for ${address}: ${error.message}`,
        )
      }
    })
  }

  query(address: string, options: QueryOptions = {}): Promise<OscMessage> {
    const socket = this.socket
    if (!socket || this.closed) {
      return Promise.reject(new Error('desk connection is closed'))
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS
    return new Promise<OscMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiters = this.pending.get(address)
        if (waiters) {
          const remaining = waiters.filter((waiter) => waiter.timer !== timer)
          if (remaining.length > 0) this.pending.set(address, remaining)
          else this.pending.delete(address)
        }
        reject(new Error(`timeout waiting for ${address}`))
      }, timeoutMs)

      const waiters = this.pending.get(address)
      if (waiters) waiters.push({ resolve, reject, timer })
      else this.pending.set(address, [{ resolve, reject, timer }])

      try {
        this.send(address, options.args ?? [], options.types)
      } catch (error) {
        clearTimeout(timer)
        const pending = this.pending.get(address)
        if (pending) {
          this.pending.set(
            address,
            pending.filter((waiter) => waiter.timer !== timer),
          )
          if (pending.length === 0) this.pending.delete(address)
        }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  queryNode(path: string, options: QueryOptions = {}): Promise<OscMessage> {
    const normalized = path.replace(/^\/+/, '').replace(/\/+$/, '')
    if (!normalized) {
      return Promise.reject(new Error('/node needs a non-empty path'))
    }
    if (!this.socket || this.closed) {
      return Promise.reject(new Error('desk connection is closed'))
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS
    return new Promise<OscMessage>((resolve, reject) => {
      const waiter = {
        path: normalized,
        resolve,
        reject,
        timer: undefined as unknown as NodeJS.Timeout,
      }
      waiter.timer = setTimeout(() => {
        this.nodeWaiters.delete(waiter)
        reject(new Error(`timeout waiting for /node/${normalized}`))
      }, timeoutMs)
      this.nodeWaiters.add(waiter)
      try {
        this.send('/node', [normalized], 's')
      } catch (error) {
        clearTimeout(waiter.timer)
        this.nodeWaiters.delete(waiter)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  addMeterBank(bank: number): void {
    this.setMeterBanks([...this.meterBanks, bank])
  }

  setMeterBanks(banks: Iterable<number>): void {
    if (this.options.supportsMeters === false) return
    const next = new Set<number>()
    for (const bank of banks) {
      if (Number.isInteger(bank) && bank >= 0 && bank <= 15) next.add(bank)
    }

    let changed = false
    for (const bank of [...this.meterBanks]) {
      if (!next.has(bank)) {
        this.meterBanks.delete(bank)
        changed = true
      }
    }
    for (const bank of next) {
      if (!this.meterBanks.has(bank)) {
        this.meterBanks.add(bank)
        changed = true
      }
    }
    if (changed) this.subscribeMeters()
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    this.started = false

    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer)
    if (this.meterTimer) clearInterval(this.meterTimer)
    if (this.healthTimer) clearInterval(this.healthTimer)
    this.keepaliveTimer = null
    this.meterTimer = null
    this.healthTimer = null

    for (const waiters of this.pending.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('desk connection closed'))
      }
    }
    this.pending.clear()

    for (const waiter of this.nodeWaiters) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('desk connection closed'))
    }
    this.nodeWaiters.clear()

    const socket = this.socket
    this.socket = null
    if (socket) {
      try {
        socket.close()
      } catch {
        // Socket may already be closed.
      }
    }
  }

  private onMessage(data: Buffer): void {
    let messages: OscMessage[]
    try {
      messages = decodePacket(new Uint8Array(data))
    } catch {
      return
    }

    for (const message of messages) {
      // The X32 replies with the non-standard bare address "node". Several
      // queries can be in flight, so match the longest requested path; replies
      // only arrive for paths this proxy asked for.
      if (message.address === 'node' || message.address === '/node') {
        if (this.nodeWaiters.size > 0 && this.resolveNodeReply(message)) {
          continue
        }
        // Unmatched node lines belong to /showdump; let onParam route them.
      }

      const meter = meterFromMessage(message)
      if (meter) {
        let values: number[]
        try {
          values =
            this.options.meterFormat === 'xair'
              ? decodeXAirMeterBlob(meter.blob)
              : decodeMeterBlob(meter.blob)
        } catch {
          continue
        }
        this.callbacks.onMeter(meter.bank, values, meter.blob)
        continue
      }

      this.resolve(message)
      if (message.address !== '/xinfo' && message.address !== '/status') {
        this.callbacks.onParam(message)
      }
    }
  }

  private resolveNodeReply(message: OscMessage): boolean {
    let best: NodeWaiter | null = null
    for (const waiter of this.nodeWaiters) {
      if (!nodeReplyMatches(waiter.path, message)) continue
      if (!best || waiter.path.length > best.path.length) best = waiter
    }
    if (!best) return false

    for (const waiter of [...this.nodeWaiters]) {
      if (waiter.path !== best.path) continue
      this.nodeWaiters.delete(waiter)
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
    return true
  }

  private resolve(message: OscMessage): void {
    let address = message.address
    let waiters = this.pending.get(address)

    if (!waiters) {
      // The X32 answers a header query with its first leaf, for example
      // /ch/01/mix -> /ch/01/mix/on or /config/mute -> /config/mute/1.
      // Match the longest pending prefix so overlapping queries stay distinct.
      let best: string | null = null
      for (const candidate of this.pending.keys()) {
        if (!message.address.startsWith(`${candidate}/`)) continue
        if (!best || candidate.length > best.length) best = candidate
      }
      if (!best) return
      address = best
      waiters = this.pending.get(address)
    }

    if (!waiters) return
    this.pending.delete(address)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
  }

  private startTimers(): void {
    const subscription = this.options.subscriptionPath?.(this.localPort) ?? '/xremote'
    this.send(subscription, [])
    this.keepaliveTimer = setInterval(() => {
      try {
        this.send(subscription, [])
      } catch {
        // stop() has run or the socket is closing.
      }
    }, this.options.xremoteIntervalMs)

    if (this.options.supportsMeters !== false) {
      this.subscribeMeters()
      this.meterTimer = setInterval(
        () => this.subscribeMeters(),
        this.options.meterIntervalMs,
      )
    }

    this.healthTimer = setInterval(() => {
      void this.query(this.options.healthPath ?? '/xinfo', { timeoutMs: 1200 }).then(
        () => {
          this.healthFailures = 0
        },
        (error: unknown) => {
          this.healthFailures += 1
          if (this.healthFailures >= HEALTH_FAILURES) {
            this.fail(
              `desk at ${this.host}:${this.port} stopped responding` +
                (error instanceof Error ? ` (${error.message})` : ''),
            )
          }
        },
      )
    }, HEALTH_INTERVAL_MS)
  }

  private subscribeMeters(): void {
    if (!this.started || this.closed) return
    for (const bank of this.meterBanks) {
      try {
        this.send('/meters', [`/meters/${bank}`])
      } catch {
        return
      }
    }
  }

  private fail(message: string): void {
    if (this.closed || this.failed) return
    this.failed = true
    this.callbacks.onFatal(message)
    this.stop()
  }
}

function nodeReplyMatches(path: string, message: OscMessage): boolean {
  const text = message.args.find(
    (arg): arg is string => typeof arg === 'string',
  )
  if (!text) return false
  const prefix = `/${path}`
  if (text === prefix) return true
  const next = text.charAt(prefix.length)
  return text.startsWith(prefix) && /[\s/]/.test(next)
}

function meterFromMessage(
  message: OscMessage,
): { bank: number; blob: Uint8Array } | null {
  let bank: number | null = null

  if (message.address.startsWith('/meters/')) {
    const suffix = message.address.slice('/meters/'.length)
    const parsed = Number(suffix)
    if (Number.isInteger(parsed)) bank = parsed
  }

  let blob: Uint8Array | null = null
  for (const arg of message.args) {
    if (arg instanceof Uint8Array) {
      blob = arg
      break
    }
  }

  if (bank === null && typeof message.args[0] === 'string') {
    const match = /^\/meters\/(\d+)$/.exec(message.args[0])
    if (match) bank = Number(match[1])
  }

  if (bank === null || !blob) return null
  return { bank, blob }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
