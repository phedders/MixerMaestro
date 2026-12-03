import type { WebSocket } from 'ws'
import type {
  ClientInfo,
  MeterFrame,
  ParamEntry,
  PolicyInfo,
  ServerMessage,
  XRemoteStatus,
} from '../../../packages/core/xremote.ts'
import type { AuthUser } from './auth.ts'
import type { XRemoteProxy } from './proxy.ts'

interface WebClient {
  ws: WebSocket
  user: AuthUser
  ip: string
  since: number
  alive: boolean
}

/**
 * Fans proxy events out to browser clients. Parameter and meter updates are
 * coalesced so a busy scene recall becomes a handful of frames instead of
 * hundreds of WebSocket messages.
 */
export class WebHub {
  private readonly proxy: XRemoteProxy
  private readonly clients = new Set<WebClient>()
  private readonly pendingParams = new Map<string, ParamEntry>()
  private readonly pendingMeters = new Map<number, MeterFrame>()

  private paramTimer: NodeJS.Timeout | null = null
  private meterTimer: NodeJS.Timeout | null = null
  private statusTimer: NodeJS.Timeout | null = null
  private clientTimer: NodeJS.Timeout | null = null
  private tickTimer: NodeJS.Timeout | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null

  private lastStatus: XRemoteStatus
  private lastClients: ClientInfo[] = []
  private lastPolicy: PolicyInfo | null = null

  constructor(proxy: XRemoteProxy) {
    this.proxy = proxy
    this.lastStatus = proxy.status()

    this.tickTimer = setInterval(() => {
      this.status(this.proxy.status())
      // Refresh the admin client table even when no membership event fired so
      // packet counters and "last seen" do not go stale.
      if (this.clients.size > 0) {
        this.lastClients = this.proxy.clientsInfo()
        this.lastPolicy = this.proxy.policyInfo()
        this.pushClientList()
      }
    }, 5000)

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.alive) {
          client.ws.terminate()
          continue
        }
        client.alive = false
        try {
          client.ws.ping()
        } catch {
          client.ws.terminate()
        }
      }
    }, 30_000)
  }

  get count(): number {
    return this.clients.size
  }

  add(ws: WebSocket, user: AuthUser, ip: string): void {
    const client: WebClient = {
      ws,
      user,
      ip,
      since: Date.now(),
      alive: true,
    }
    this.clients.add(client)
    this.proxy.setWebClients(this.clients.size)

    ws.on('pong', () => {
      client.alive = true
    })

    const admin = user.role === 'admin'
    this.send(ws, {
      type: 'hello',
      session: { user: user.name, role: user.role },
      status: this.lastStatus,
      params: this.proxy.storeEntries(),
      clients: admin ? this.lastClients : null,
      policy: admin ? this.lastPolicy : null,
    })

    if (admin && this.lastPolicy) {
      // The cached list may be empty right after startup.
      this.send(ws, {
        type: 'clients',
        clients: this.lastClients,
        policy: this.lastPolicy,
      })
    }

    this.pushClientList()
  }

  remove(ws: WebSocket): void {
    for (const client of this.clients) {
      if (client.ws === ws) this.clients.delete(client)
    }
    this.proxy.setWebClients(this.clients.size)
  }

  param(entry: ParamEntry): void {
    this.pendingParams.set(entry.address, entry)
    if (this.paramTimer) return
    this.paramTimer = setTimeout(() => {
      this.paramTimer = null
      const params = [...this.pendingParams.values()]
      this.pendingParams.clear()
      if (params.length === 0) return
      this.broadcast({ type: 'params', params })
    }, 50)
  }

  meter(frame: MeterFrame): void {
    this.pendingMeters.set(frame.bank, frame)
    if (this.meterTimer) return
    this.meterTimer = setTimeout(() => {
      this.meterTimer = null
      const frames = [...this.pendingMeters.values()]
      this.pendingMeters.clear()
      if (frames.length === 0) return
      this.broadcast({ type: 'meters', frames, at: Date.now() })
    }, 40)
  }

  status(status: XRemoteStatus): void {
    this.lastStatus = status
    if (this.statusTimer) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null
      this.broadcast({ type: 'status', status: this.lastStatus })
    }, 80)
  }

  updateClients(list: ClientInfo[], policy: PolicyInfo): void {
    this.lastClients = list
    this.lastPolicy = policy
    if (this.clientTimer) return
    this.clientTimer = setTimeout(() => {
      this.clientTimer = null
      this.pushClientList()
    }, 200)
  }

  close(): void {
    for (const timer of [
      this.paramTimer,
      this.meterTimer,
      this.statusTimer,
      this.clientTimer,
      this.tickTimer,
      this.heartbeatTimer,
    ]) {
      if (timer) clearInterval(timer)
    }
    this.paramTimer = null
    this.meterTimer = null
    this.statusTimer = null
    this.clientTimer = null
    this.tickTimer = null
    this.heartbeatTimer = null

    for (const client of this.clients) {
      try {
        client.ws.close(1001, 'server shutting down')
      } catch {
        client.ws.terminate()
      }
    }
    this.clients.clear()
  }

  private pushClientList(): void {
    if (!this.lastPolicy) return
    const payload: ServerMessage = {
      type: 'clients',
      clients: this.lastClients,
      policy: this.lastPolicy,
    }
    for (const client of this.clients) {
      if (client.user.role !== 'admin') continue
      this.send(client.ws, payload)
    }
  }

  private broadcast(message: ServerMessage): void {
    const payload = JSON.stringify(message)
    for (const client of this.clients) {
      if (client.ws.readyState === 1) {
        try {
          client.ws.send(payload)
        } catch {
          client.ws.terminate()
        }
      }
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState !== 1) return
    try {
      ws.send(JSON.stringify(message))
    } catch {
      ws.terminate()
    }
  }
}
