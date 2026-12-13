import WebSocket, { type RawData } from 'ws'
import type { SurfaceUnitConfig } from '../../../packages/core/surfaces.ts'
import type { MidiEndpoint } from './transport.ts'

export interface WsBridgeOptions {
  id: string
  /** Bridge base URL, e.g. ws://controller-host:9123 or a full /ws/<device> URL. */
  url: string
  /** Device id for /ws/<device>; omitted uses the default device. */
  device?: string
  token?: string
  reconnectMs?: number
}

/**
 * MIDI endpoint backed by Service Maestro's av-ws-bridge.
 *
 * The bridge runs beside the controller hardware and exposes the generic MIDI
 * model over WebSocket. Incoming `midi` events carry the complete raw message;
 * outgoing feedback is sent as a `raw` command.
 */
export class WsBridgeEndpoint implements MidiEndpoint {
  readonly id: string
  readonly kind = 'ws-bridge'

  private readonly url: string
  private readonly reconnectMs: number
  private socket: WebSocket | null = null
  private openState = false
  private closed = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private readonly messageHandlers = new Set<(data: Uint8Array) => void>()
  private readonly closeHandlers = new Set<(reason: string) => void>()

  constructor(options: WsBridgeOptions) {
    this.id = options.id
    this.url = bridgeUrl(options.url, options.device, options.token)
    this.reconnectMs = Math.max(500, options.reconnectMs ?? 3000)
  }

  async open(): Promise<void> {
    if (this.openState) return
    this.closed = false
    try {
      await this.connect()
    } catch {
      // Keep retrying in the background so a bridge that starts after the
      // proxy does not permanently disable the surface runtime.
      this.scheduleReconnect()
    }
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.openState = false
    const socket = this.socket
    this.socket = null
    try {
      socket?.close()
    } catch {
      // already gone
    }
    for (const handler of this.closeHandlers) handler('closed')
    this.closeHandlers.clear()
  }

  send(data: Uint8Array): void {
    const socket = this.socket
    if (!this.openState || !socket) {
      throw new Error(`av-ws-bridge ${this.id} is not connected`)
    }
    socket.send(
      JSON.stringify({
        type: 'command',
        command: 'raw',
        bytes: [...data],
      }),
    )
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

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url)
      this.socket = socket
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          socket.terminate()
        } catch {
          // ignore
        }
        reject(new Error(`timed out connecting to ${this.url}`))
      }, 5000)

      socket.once('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.openState = true
        resolve()
      })

      socket.on('message', (data) => this.handleMessage(data))

      socket.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      })

      socket.on('close', () => {
        clearTimeout(timer)
        this.openState = false
        if (this.socket === socket) this.socket = null
        this.scheduleReconnect()
      })
    })
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed) return
      void this.connect().catch(() => {
        this.scheduleReconnect()
      })
    }, this.reconnectMs)
  }

  private handleMessage(data: RawData): void {
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    const record = message as {
      type?: unknown
      events?: unknown
      connected?: unknown
    }
    if (record.type !== 'midi' || !Array.isArray(record.events)) return

    for (const event of record.events) {
      if (!event || typeof event !== 'object') continue
      const raw = (event as { raw?: unknown }).raw
      if (!Array.isArray(raw) || raw.length === 0) continue
      const bytes = new Uint8Array(
        raw.map((value) => Math.max(0, Math.min(255, Number(value) || 0))),
      )
      for (const handler of this.messageHandlers) handler(bytes)
    }
  }
}

function bridgeUrl(base: string, device?: string, token?: string): string {
  const url = new URL(base)
  if (!/\/ws(\/|$)/.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/$/, '')}/ws${
      device ? `/${encodeURIComponent(device)}` : ''
    }`
  }
  if (token && !url.searchParams.has('token')) {
    url.searchParams.set('token', token)
  }
  return url.toString()
}

export function createWsBridgeEndpoint(
  unit: SurfaceUnitConfig,
): WsBridgeEndpoint | null {
  if (unit.transport !== 'ws-bridge') return null
  if (!unit.endpoint) {
    throw new Error(`surface ${unit.id} needs a ws-bridge endpoint URL`)
  }
  return new WsBridgeEndpoint({
    id: unit.id,
    url: unit.endpoint,
    device: unit.device,
    token: unit.token,
  })
}
