import dgram from 'node:dgram'
import { decodePacket, encodeMessage } from '../../shared/osc.ts'
import type { OscArgument } from '../../shared/osc.ts'
import { parseIdentity, type ConsoleIdentity } from './identity.ts'
import { decodeMeterBlob } from './meters.ts'

const QUERY_TIMEOUT_MS = 900
const CONCURRENCY = 16

export class X32Client {
  /** Called for every non-meter OSC message (queries and console pushes). */
  onParam?: (address: string, args: OscArgument[]) => void

  private readonly host: string
  private readonly port: number
  private socket: dgram.Socket | null = null
  private meterTimer: NodeJS.Timeout | null = null
  private onMeterPacket?: (address: string, values: number[]) => void
  private pending = new Map<
    string,
    { resolve: (args: OscArgument[]) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >()
  private remoteTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(host: string, port: number) {
    this.host = host
    this.port = port
  }

  async connect(): Promise<ConsoleIdentity> {
    const socket = dgram.createSocket('udp4')
    this.socket = socket

    socket.on('message', (data) => {
      let messages
      try {
        messages = decodePacket(new Uint8Array(data))
      } catch {
        return
      }
      for (const message of messages) {
        if (
          message.address.startsWith('/meters/') &&
          message.args[0] instanceof Uint8Array
        ) {
          this.onMeterPacket?.(
            message.address,
            decodeMeterBlob(message.args[0]),
          )
          continue
        }

        this.onParam?.(message.address, message.args)

        const waiter = this.pending.get(message.address)
        if (!waiter) continue
        this.pending.delete(message.address)
        clearTimeout(waiter.timer)
        waiter.resolve(message.args)
      }
    })

    socket.on('error', () => {
      // A UDP error is not fatal for the whole bridge; unanswered queries time out.
    })

    await new Promise<void>((resolve, reject) => {
      socket.bind(0, () => resolve())
      socket.once('error', reject)
    })

    let lastError: Error | null = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const args = await this.query('/xinfo', 1200)
        const identity = parseIdentity(args)
        this.startKeepalive()
        return identity
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await delay(250)
      }
    }

    this.close()
    throw new Error(
      `No /xinfo reply from ${this.host}:${this.port}. Check the console IP and that the network allows UDP ${this.port}.`,
      { cause: lastError },
    )
  }

  /** Subscribe to the meter banks used by the UI; the console streams for 10 s. */
  startMeters(onPacket: (address: string, values: number[]) => void) {
    this.onMeterPacket = onPacket
    this.stopMeterTimer()

    const subscribe = () => {
      if (this.closed) return
      for (const id of ['/meters/2', '/meters/4', '/meters/9']) {
        try {
          this.send('/meters', [id])
        } catch {
          // Socket closed; the bridge will restart metering on reconnect.
        }
      }
    }

    subscribe()
    this.meterTimer = setInterval(subscribe, 7000)
  }

  stopMeters() {
    this.stopMeterTimer()
    this.onMeterPacket = undefined
  }

  private stopMeterTimer() {
    if (this.meterTimer) {
      clearInterval(this.meterTimer)
      this.meterTimer = null
    }
  }

  private startKeepalive() {
    if (this.remoteTimer) return
    const ping = () => {
      if (this.closed) return
      try {
        this.send('/xremote', [])
      } catch {
        // Socket closed between ticks.
      }
    }
    ping()
    this.remoteTimer = setInterval(ping, 1500)
  }

  private send(address: string, args: OscArgument[]) {
    if (!this.socket) throw new Error('OSC socket is not open')
    const packet = encodeMessage({ address, args })
    this.socket.send(packet, this.port, this.host)
  }

  query(address: string, timeout = QUERY_TIMEOUT_MS): Promise<OscArgument[]> {
    return new Promise<OscArgument[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(address)
        reject(new Error(`Timeout waiting for ${address}`))
      }, timeout)

      this.pending.set(address, { resolve, reject, timer })

      try {
        this.send(address, [])
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(address)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async download(
    addresses: string[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ raw: Map<string, OscArgument[]>; missing: string[] }> {
    const raw = new Map<string, OscArgument[]>()
    const missing: string[] = []
    let done = 0
    const queue = [...addresses]

    const worker = async () => {
      for (;;) {
        const address = queue.shift()
        if (!address) return
        try {
          raw.set(address, await this.query(address))
        } catch {
          missing.push(address)
        }
        done += 1
        onProgress?.(done, addresses.length)
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, addresses.length) }, worker),
    )

    // One bounded retry for parameters that were dropped in the first pass.
    if (missing.length > 0) {
      const retry = missing.splice(0, 120)
      const retryQueue = [...retry]
      const retryWorker = async () => {
        for (;;) {
          const address = retryQueue.shift()
          if (!address) return
          try {
            raw.set(address, await this.query(address, 1200))
          } catch {
            missing.push(address)
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, retryQueue.length) }, retryWorker),
      )
      missing.push(...retry.slice(120))
    }

    return { raw, missing }
  }

  close() {
    this.closed = true
    this.stopMeters()
    if (this.remoteTimer) {
      clearInterval(this.remoteTimer)
      this.remoteTimer = null
    }
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('Connection closed'))
    }
    this.pending.clear()
    try {
      this.socket?.close()
    } catch {
      // The socket may never have reached the bound state.
    }
    this.socket = null
  }
}


function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
