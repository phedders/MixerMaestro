/**
 * Transport boundary for surface hardware.
 *
 * The MCU driver does not care whether bytes arrive over an embedded RTP-MIDI
 * session, rtpmidid exposed through ALSA, or a local USB interface bridged by
 * ALSA / PipeWire / JACK. Implementations only need to move opaque MIDI bytes.
 */

export type MidiDataHandler = (data: Uint8Array) => void
export type MidiCloseHandler = (reason: string) => void

export interface MidiEndpoint {
  readonly id: string
  readonly kind: string
  open(): Promise<void>
  close(): void
  send(data: Uint8Array): void
  onMessage(handler: MidiDataHandler): () => void
  onClose(handler: MidiCloseHandler): () => void
  isOpen(): boolean
}

/**
 * In-memory endpoint pair for tests and for a future browser "virtual surface"
 * preview. host.send() appears at device.onMessage(), and device.send() appears
 * at host.onMessage(). `injectHost` / `injectDevice` simulate the other side.
 */
export class VirtualMidiEndpoint implements MidiEndpoint {
  readonly id: string
  readonly kind = 'virtual'

  private readonly messageHandlers = new Set<MidiDataHandler>()
  private readonly closeHandlers = new Set<MidiCloseHandler>()
  private openState = false
  private peer: VirtualMidiEndpoint | null = null

  constructor(id: string) {
    this.id = id
  }

  attachPeer(peer: VirtualMidiEndpoint): void {
    this.peer = peer
  }

  async open(): Promise<void> {
    this.openState = true
  }

  close(): void {
    if (!this.openState) return
    this.openState = false
    for (const handler of this.closeHandlers) handler('closed')
    this.closeHandlers.clear()
    this.messageHandlers.clear()
  }

  isOpen(): boolean {
    return this.openState
  }

  send(data: Uint8Array): void {
    if (!this.openState) throw new Error(`virtual endpoint ${this.id} is closed`)
    this.peer?.deliver(data)
  }

  onMessage(handler: MidiDataHandler): () => void {
    this.messageHandlers.add(handler)
    return () => this.messageHandlers.delete(handler)
  }

  onClose(handler: MidiCloseHandler): () => void {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  /** Simulate the far side sending a message to this endpoint. */
  inject(data: Uint8Array): void {
    this.peer?.deliver(data)
  }

  private deliver(data: Uint8Array): void {
    if (!this.openState) return
    for (const handler of this.messageHandlers) handler(data)
  }
}

export function createVirtualMidiPair(id: string): {
  host: VirtualMidiEndpoint
  device: VirtualMidiEndpoint
} {
  const host = new VirtualMidiEndpoint(`${id}:host`)
  const device = new VirtualMidiEndpoint(`${id}:device`)
  host.attachPeer(device)
  device.attachPeer(host)
  return { host, device }
}
