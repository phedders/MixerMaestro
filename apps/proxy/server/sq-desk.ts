import net from 'node:net'
import type { OscArgument, OscMessage } from '../../../packages/core/osc.ts'
import type { DeskIdentity } from '../../../packages/core/xremote.ts'
import type {
  DeskCallbacks,
  DeskTransport,
  QueryOptions,
} from './desk.ts'
import {
  SqMidiDecoder,
  encodeSqNrpn,
  encodeSqNrpnGet,
  sqNrpnAddress,
  type NrpnEvent,
} from './sq-midi.ts'

export interface SqDeskOptions {
  host: string
  port: number
  /** Wait for the console's initial state burst before enabling writes. */
  drainMs?: number
  midiChannel?: number
}

interface Waiter {
  resolve(message: OscMessage): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

const DEFAULT_QUERY_TIMEOUT_MS = 1500

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class SqDesk implements DeskTransport {
  readonly host: string
  readonly port: number

  private readonly options: SqDeskOptions
  private readonly callbacks: DeskCallbacks
  private readonly decoder = new SqMidiDecoder()
  private readonly pending = new Map<string, Waiter[]>()
  private socket: net.Socket | null = null
  private closed = false
  private ready = false

  constructor(options: SqDeskOptions, callbacks: DeskCallbacks) {
    this.options = options
    this.callbacks = callbacks
    this.host = options.host
    this.port = options.port
  }

  async start(): Promise<DeskIdentity> {
    if (this.socket) throw new Error('SQ connection already started')
    const socket = net.createConnection({ host: this.host, port: this.port })
    this.socket = socket
    socket.on('data', (data) => this.onData(data))

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        socket.off('connect', onConnect)
        reject(
          new Error(
            `cannot connect to SQ MIDI at ${this.host}:${this.port}: ${error.message}`,
          ),
        )
      }
      const onConnect = () => {
        socket.off('error', onError)
        resolve()
      }
      socket.once('error', onError)
      socket.once('connect', onConnect)
    })

    socket.on('error', (error) => {
      this.fail(`SQ socket error: ${error.message}`)
    })
    socket.on('close', () => {
      if (!this.closed) this.fail('SQ closed the MIDI connection')
    })

    const drainMs = this.options.drainMs ?? 450
    await delay(drainMs)
    if (this.closed) throw new Error('SQ connection closed while starting')
    this.ready = true
    return {
      name: 'Allen & Heath SQ',
      model: 'SQ',
      firmware: '',
      host: this.host,
      port: this.port,
    }
  }

  send(address: string, args: OscArgument[]): void {
    const socket = this.socket
    if (!socket || this.closed || !this.ready) {
      throw new Error('SQ connection is not ready')
    }
    const value = typeof args[0] === 'number' ? args[0] : Number(args[0])
    const packet = encodeSqNrpn(
      address,
      Number.isFinite(value) ? value : 0,
      this.options.midiChannel ?? 0,
    )
    if (!packet) throw new Error(`unsupported SQ parameter ${address}`)
    socket.write(packet)
  }

  query(address: string, options: QueryOptions = {}): Promise<OscMessage> {
    const socket = this.socket
    if (!socket || this.closed || !this.ready) {
      return Promise.reject(new Error('SQ connection is closed'))
    }
    const packet = encodeSqNrpnGet(address, this.options.midiChannel ?? 0)
    if (!packet) return Promise.reject(new Error(`unsupported SQ parameter ${address}`))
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
      socket.write(packet)
    })
  }

  queryNode(): Promise<OscMessage> {
    return Promise.reject(
      new Error('/node is only available on the X32/M32 OSC transport'),
    )
  }

  setMeterBanks(): void {
    // SQ metering is not mapped yet.
  }

  addMeterBank(): void {
    // The SQ MIDI profile does not expose the X32 meter blob.
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    this.ready = false
    for (const waiters of this.pending.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('SQ connection closed'))
      }
    }
    this.pending.clear()
    const socket = this.socket
    this.socket = null
    socket?.destroy()
  }

  private onData(data: Buffer | string): void {
    const bytes = typeof data === 'string' ? Buffer.from(data) : data
    const events = this.decoder.push(new Uint8Array(bytes))
    for (const event of events) this.emitEvent(event)
  }

  private emitEvent(event: NrpnEvent): void {
    const address = sqNrpnAddress(event.msb, event.lsb)
    const message: OscMessage = {
      address,
      args: [event.value],
      types: 'i',
    }
    this.callbacks.onParam(message)
    this.resolve(message)
  }

  private resolve(message: OscMessage): void {
    const waiters = this.pending.get(message.address)
    if (!waiters) return
    this.pending.delete(message.address)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(message)
    }
  }

  private fail(message: string): void {
    if (this.closed) return
    this.callbacks.onFatal(message)
    this.stop()
  }
}
