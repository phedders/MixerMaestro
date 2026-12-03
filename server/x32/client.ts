import dgram from 'node:dgram'
import { decodePacket, encodeMessage } from '../../shared/osc.ts'
import type { OscArgument } from '../../shared/osc.ts'

export interface ConsoleIdentity {
  name: string
  model: string
  firmware: string
}

const QUERY_TIMEOUT_MS = 900
const CONCURRENCY = 16

export class X32Client {
  private readonly host: string
  private readonly port: number
  private socket: dgram.Socket | null = null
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

function parseIdentity(args: OscArgument[]): ConsoleIdentity {
  const strings = args.filter((arg): arg is string => typeof arg === 'string')
  const isIp = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value)
  const isFirmware = (value: string) =>
    /^\d+\.\d+$/.test(value) && !isIp(value)

  // X32/M32: /xinfo replies with IP, console name, model, firmware.
  if (strings.length >= 4 && isIp(strings[0])) {
    return {
      name: strings[1] || strings[2],
      model: strings[2] || 'X32',
      firmware: isFirmware(strings[3]) ? strings[3] : '',
    }
  }

  const firmware = strings.find(isFirmware) ?? ''
  const models = /^(x32|x32rack|x32c|x32producer|m32|m32r|m32c|wing|wingrack|wingcompact)$/i
  const model =
    strings.find((value) => models.test(value)) ??
    strings.find((value) => /^(x32|m32|wing)/i.test(value)) ??
    'X32'
  const name =
    strings.find(
      (value) =>
        value !== model && value !== firmware && !isIp(value) && value !== '',
    ) ?? model

  return { name, model, firmware }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
