// @ts-expect-error -- vendored CommonJS AppleMIDI implementation
import Session from './rtp-midi/Session.cjs'
import type { SurfaceUnitConfig } from '../../../packages/core/surfaces.ts'
import type { MidiEndpoint } from './transport.ts'

export interface RtpMidiOptions {
  id: string
  host: string
  port?: number
  /** Local even control port; the data port is localPort + 1. */
  localPort?: number
  name?: string
}

/**
 * Native AppleMIDI / RTP-MIDI session initiator.
 *
 * The X-TOUCH and X-TOUCH EXTENDER use RTP-MIDI slave mode: the controller
 * listens on UDP 5004 and the host starts the session. The vendored protocol
 * implementation handles invitation, synchronisation and RTP MIDI frames.
 */
export class RtpMidiEndpoint implements MidiEndpoint {
  readonly id: string
  readonly kind = 'rtp-midi'

  private readonly host: string
  private readonly port: number
  private readonly localPort: number
  private readonly name: string
  private session: any = null
  private stream: any = null
  private openState = false
  private closed = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private readyTimer: NodeJS.Timeout | null = null
  private pending: Uint8Array[] = []
  private readonly messageHandlers = new Set<(data: Uint8Array) => void>()
  private readonly closeHandlers = new Set<(reason: string) => void>()

  constructor(options: RtpMidiOptions) {
    this.id = options.id
    this.host = options.host
    this.port = options.port ?? 5004
    this.localPort =
      options.localPort ?? 6000 + 2 * Math.floor(Math.random() * 400)
    this.name = options.name ?? 'Mixer Maestro'
  }

  async open(): Promise<void> {
    if (this.session) return
    this.closed = false
    const session = new Session(
      this.localPort,
      this.name,
      this.name,
      undefined,
      false,
      4,
    )
    this.session = session
    session.on('error', () => {
      this.scheduleReconnect()
    })
    session.on('ready', () => {
      this.connectRemote()
    })
    session.on('streamAdded', ({ stream }: { stream: any }) => {
      this.attachStream(stream)
    })
    session.start()
  }

  close(): void {
    this.closed = true
    this.openState = false
    this.stream = null
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.reconnectTimer = null
    this.readyTimer = null
    const session = this.session
    this.session = null
    try {
      session?.end(() => {})
    } catch {
      // already closed
    }
    for (const handler of this.closeHandlers) handler('closed')
    this.closeHandlers.clear()
  }

  send(data: Uint8Array): void {
    if (!this.openState || !this.stream) {
      this.pending.push(data)
      if (this.pending.length > 128) this.pending.shift()
      return
    }
    this.write(data)
  }

  onMessage(handler: (data: Uint8Array) => void): () => void {
    this.messageHandlers.add(handler)
    return () => this.messageHandlers.delete(handler)
  }

  onClose(handler: (reason: string) => void): () => void {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  isOpen(): boolean {
    return this.openState
  }

  private connectRemote(): void {
    if (this.closed || !this.session) return
    try {
      this.session.connect({ address: this.host, port: this.port })
    } catch {
      this.scheduleReconnect()
    }
  }

  private attachStream(stream: any): void {
    this.stream = stream
    this.openState = false
    const markReady = () => {
      if (this.readyTimer) clearTimeout(this.readyTimer)
      const check = () => {
        if (this.closed || this.stream !== stream) return
        // The stream only accepts timestamped MIDI once the CK exchange has
        // produced a latency/time difference.
        if (stream.latency !== null && stream.timeDifference !== null) {
          this.openState = true
          const queued = this.pending
          this.pending = []
          for (const data of queued) this.write(data)
          return
        }
        this.readyTimer = setTimeout(check, 250)
      }
      this.readyTimer = setTimeout(check, 250)
    }
    markReady()
    stream.on('established', markReady)
    stream.on('message', (_delta: number, message: Buffer) => {
      const bytes = new Uint8Array(message)
      for (const handler of this.messageHandlers) handler(bytes)
    })
    stream.on('disconnected', () => {
      if (this.stream === stream) this.stream = null
      this.openState = false
      this.scheduleReconnect()
    })
  }

  private write(data: Uint8Array): void {
    if (!this.stream || !this.session) return
    try {
      // Timestamp 0 means "play now". Clock-synchronisation timestamps are
      // interpreted against the peer's clock; a stale or skewed offset can make
      // feedback look like it arrived in the past, and controllers such as the
      // X-TOUCH then drop it instead of moving the motor fader.
      this.stream.sendMessage({
        timestamp: 0,
        commands: [{ deltaTime: 0, data: Buffer.from(data) }],
      })
    } catch {
      // The session will reconnect; dropping one feedback frame is harmless.
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed) return
      this.connectRemote()
    }, 3000)
  }
}

export function createRtpMidiEndpoint(
  unit: SurfaceUnitConfig,
): RtpMidiEndpoint | null {
  if (unit.transport !== 'rtp') return null
  if (!unit.endpoint) {
    throw new Error(`surface ${unit.id} needs an RTP-MIDI host`)
  }
  const url = new URL(
    unit.endpoint.includes('://')
      ? unit.endpoint
      : `rtp://${unit.endpoint}`,
  )
  return new RtpMidiEndpoint({
    id: unit.id,
    host: url.hostname,
    port: unit.port ?? (url.port ? Number(url.port) : 5004),
    localPort: unit.localPort,
    name: unit.label ?? unit.id,
  })
}
