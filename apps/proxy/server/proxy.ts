import dgram from 'node:dgram'
import { Buffer } from 'node:buffer'
import { BlockList, isIPv6 } from 'node:net'
import {
  decodePacket,
  encodeBundle,
  encodeMessage,
  type OscArgument,
  type OscMessage,
} from '../../../packages/core/osc.ts'
import {
  entryToMessage,
  fromParamArgs,
  toParamArgs,
  toParamEntry,
  type ClientInfo,
  type DeskHistoryEntry,
  type DeskIdentity,
  type DeskMode,
  type DeskRetryState,
  type DeskLinkState,
  type MeterFrame,
  type ParamArg,
  type ParamEntry,
  type PolicyInfo,
  type RefreshProgress,
  type Role,
  type XRemoteStatus,
} from '../../../packages/core/xremote.ts'
import { Auth, type AuthUser } from './auth.ts'
import {
  parseCidr,
  parseHostPort,
  type AclRule,
  type XRemoteConfig,
} from './config.ts'
import { Desk, type DeskTransport } from './desk.ts'
import {
  createMixerAdapter,
  type MixerAdapter,
} from './mixer-adapter.ts'
import { DemoDesk } from './demo.ts'
import type { WebSocket } from 'ws'
import { SqDesk } from './sq-desk.ts'
import {
  accessFor,
  checkAccess,
  explainDenied,
  isAction,
  isLocalAddress,
} from './policy.ts'
import { ParamStore } from './state.ts'
import {
  WledOutput,
  normalizeWledConfig,
  type WledConfig,
  type WledStatus,
} from './wled.ts'

const VERSION = process.env.npm_package_version ?? '0.7.12'
// Mixing Station's initial sync can briefly exceed 1,000 OSC packets/s.
const CLIENT_RATE = 2000
const CLIENT_BURST = 4000
const SNAPSHOT_BUNDLE = 32
/** The X32 exposes meter banks 0-15. */
const MAX_METER_BANK = 15
/** Read-side subscription controls used by X32-Mix and similar clients. */
const SUBSCRIPTION_CONTROLS = new Set([
  '/batchsubscribe',
  '/formatsubscribe',
  '/renew',
  '/subscribe',
  '/unsubscribe',
])

export interface ProxyEvents {
  onParam(entry: ParamEntry): void
  onMeter(frame: MeterFrame): void
  onStatus(status: XRemoteStatus): void
  onClients(clients: ClientInfo[], policy: PolicyInfo): void
  onLog?(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
}

interface UdpClient {
  id: string
  ip: string
  /** Raw source address used for replies (may be IPv4-mapped on a UDP6 socket). */
  sendIp: string
  port: number
  /** Listener socket that received this client's packets. */
  udp?: dgram.Socket
  /** Raw OSC-over-WebSocket transport, when this client is not UDP. */
  ws?: WebSocket
  since: number
  lastSeen: number
  packets: number
  writes: number
  blocked: number
  subscribed: boolean
  meters: Set<number>
  /** Named /batchsubscribe meter groups for unsubscribe cleanup. */
  batchMeters: Map<string, Set<number>>
  aclRole: Role
  aclLabel?: string
  tokenRole?: Role
  tokenLabel?: string
  override?: Role
  role: Role
  label: string
  tokens: number
  lastRefill: number
  lastRateWarn: number
}

interface ShowDumpTarget {
  client: UdpClient
  quietTimer: NodeJS.Timeout
  hardTimer: NodeJS.Timeout
}

interface AclMatcher {
  rule: AclRule
  list: BlockList
  family: 'ipv4' | 'ipv6'
}

export class PolicyError extends Error {
  readonly status = 403
}

export class DeskOfflineError extends Error {
  readonly status = 503
}

export class BadRequestError extends Error {
  readonly status = 400
}

export class ConflictError extends Error {
  readonly status = 409
}

/**
 * The public side of the switchboard: it owns the console connection, the UDP
 * listener downstream clients talk to, the last-known parameter store and the
 * access policy.
 */
export interface ProxyOptions {
  onHistoryChange?(history: DeskHistoryEntry[]): void
}

export class XRemoteProxy {
  readonly store = new ParamStore()

  private readonly config: XRemoteConfig
  private readonly auth: Auth
  private readonly events: ProxyEvents
  private readonly adapter: MixerAdapter
  private readonly wled: WledOutput
  private readonly clients = new Map<string, UdpClient>()
  private readonly showDumpTargets = new Map<string, ShowDumpTarget>()
  private readonly overrides = new Map<string, Role>()
  private readonly aclMatchers: AclMatcher[]
  private readonly paramListeners = new Set<(entry: ParamEntry) => void>()
  private readonly options: ProxyOptions
  private deskHistory: DeskHistoryEntry[]
  private retryAttempt = 0
  private retryDelayMs = 0
  private retryAt: number | null = null

  private udp: dgram.Socket | null = null
  private udpSockets: dgram.Socket[] = []
  private desk: DeskTransport | null = null
  private linkState: DeskLinkState = 'offline'
  private message = 'Starting…'
  private identity: DeskIdentity | null = null
  private connectedAt: number | null = null
  private refreshProgress: RefreshProgress | null = null
  private webClients = 0
  private generation = 0
  private stopping = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  private sweepTimer: NodeJS.Timeout | null = null
  private clientsTimer: NodeJS.Timeout | null = null
  private refreshRunning = false
  private webOscSequence = 0

  constructor(
    config: XRemoteConfig,
    auth: Auth,
    events: ProxyEvents,
    options: ProxyOptions = {},
  ) {
    this.config = config
    this.auth = auth
    this.events = events
    this.options = options
    this.adapter = createMixerAdapter(config.mixer)
    this.wled = new WledOutput(config.wled, {
      profile: this.adapter.profile,
      onLog: (level, message) => this.events.onLog?.(level, message),
    })
    this.deskHistory = (config.deskHistory ?? []).map((entry) => ({ ...entry }))

    this.aclMatchers = config.acl.map((rule) => {
      const parsed = parseCidr(rule.cidr)
      if (!parsed) throw new Error(`invalid ACL CIDR: ${rule.cidr}`)
      const list = new BlockList()
      list.addSubnet(parsed.address, parsed.prefix, parsed.family)
      return { rule, list, family: parsed.family }
    })
  }

  async start(): Promise<void> {
    await this.bindUdp()
    this.wled.start()
    this.sweepTimer = setInterval(() => this.sweepClients(), 30_000)
    await this.connectInitialDesk()
  }

  stop(): void {
    if (this.stopping) return
    this.stopping = true
    this.generation += 1
    this.clearTimers()
    this.stopDesk()
    this.wled.stop()
    for (const id of [...this.showDumpTargets.keys()]) this.clearShowDump(id)
    for (const client of this.clients.values()) client.meters.clear()
    this.clients.clear()

    for (const client of this.clients.values()) {
      try {
        client.ws?.close(1001, 'server shutting down')
      } catch {
        // already closed
      }
    }
    for (const udp of this.udpSockets) {
      try {
        udp.close()
      } catch {
        // already closed
      }
    }
    this.udpSockets = []
    this.udp = null
  }

  status(): XRemoteStatus {
    return {
      state: this.linkState,
      mode: this.config.deskMode,
      message: this.message,
      host: this.config.deskHost,
      port: this.config.deskPort,
      identity: this.identity,
      connectedAt: this.connectedAt,
      params: this.store.size,
      udpClients: this.clients.size,
      webClients: this.webClients,
      refresh: this.refreshProgress,
      retry: this.retryState(),
      version: VERSION,
    }
  }

  setWebClients(count: number): void {
    if (count === this.webClients) return
    this.webClients = count
    this.emitStatus()
  }

  addWebOscClient(
    ws: WebSocket,
    user: AuthUser,
    remoteIp: string,
  ): string | null {
    if (this.clients.size >= this.config.maxUdpClients) {
      this.events.onLog?.('warn', 'refusing Web OSC client: client limit reached')
      return null
    }
    const ip = normalizeIp(remoteIp)
    const id = `ws:${ip}:${++this.webOscSequence}`
    const client = this.createClient(id, ip, 0)
    client.ws = ws
    client.aclRole = user.role
    client.tokenRole = user.role
    client.tokenLabel = `web osc ${user.name}`
    this.applyClientRole(client)
    this.clients.set(id, client)
    this.emitClientsSoon()
    this.events.onLog?.(
      'info',
      `Web OSC client ${id} connected as ${client.role}`,
    )
    return id
  }

  removeWebOscClient(id: string): void {
    const client = this.clients.get(id)
    if (!client) return
    this.clearShowDump(id)
    client.meters.clear()
    this.clients.delete(id)
    this.syncMeterBanks()
    this.emitClientsSoon()
  }

  handleWebOscData(id: string, data: Uint8Array): void {
    const client = this.clients.get(id)
    if (!client || this.stopping) return
    client.lastSeen = Date.now()
    client.packets += 1
    if (!this.takeClientToken(client)) return

    let messages: OscMessage[]
    try {
      messages = decodePacket(data)
    } catch (error) {
      this.events.onLog?.(
        'debug',
        `malformed Web OSC packet from ${client.id}: ${errorMessage(error)}`,
      )
      this.sendError(client, 'malformed OSC packet')
      return
    }
    if (messages.length > 256) {
      this.sendError(client, 'too many OSC messages in one packet')
      return
    }
    for (const message of messages) {
      void this.handleClientMessage(client, message)
    }
  }

  udpAddress(): { address: string; port: number } | null {
    const addresses = this.udpAddresses()
    return addresses[0]
      ? { address: addresses[0].address, port: addresses[0].port }
      : null
  }

  udpAddresses(): { address: string; port: number; family: string }[] {
    const out: { address: string; port: number; family: string }[] = []
    for (const socket of this.udpSockets) {
      try {
        const info = socket.address()
        out.push({ address: info.address, port: info.port, family: info.family })
      } catch {
        // Socket is closing.
      }
    }
    return out
  }

  storeEntries(prefix = ''): ParamEntry[] {
    return this.store.entries(prefix)
  }

  /** Read one mirrored parameter in the same JSON-safe shape as the web API. */
  getParam(address: string): ParamArg[] | undefined {
    const message = this.store.get(address)
    if (!message) return undefined
    return toParamArgs(message) ?? undefined
  }

  /**
   * Observe mirrored parameter changes. Used by the surface engine; the web
   * hub has its own callback but the two can coexist.
   */
  subscribeParam(listener: (entry: ParamEntry) => void): () => void {
    this.paramListeners.add(listener)
    return () => this.paramListeners.delete(listener)
  }

  clientsInfo(): ClientInfo[] {
    return [...this.clients.values()]
      .sort((a, b) => a.since - b.since)
      .map((client) => this.clientInfo(client))
  }

  policyInfo(): PolicyInfo {
    return {
      defaultRole: this.config.defaultRole,
      acl: this.config.acl.map((rule) => ({
        cidr: rule.cidr,
        role: rule.role,
        ...(rule.label ? { label: rule.label } : {}),
      })),
      overrides: [...this.overrides.entries()].map(([id, role]) => ({
        id,
        role,
      })),
      users: this.config.users.map((user) => ({
        name: user.name,
        role: user.role,
      })),
    }
  }

  setClientRole(id: string, role: Role | null): ClientInfo {
    const client = this.clients.get(id)
    if (!client) throw new BadRequestError(`no such client: ${id}`)
    if (role) {
      this.overrides.set(id, role)
      client.override = role
    } else {
      this.overrides.delete(id)
      delete client.override
    }
    this.applyClientRole(client)
    this.emitClients()
    this.events.onLog?.(
      'info',
      `client ${id} role set to ${client.role}${role ? ' (override)' : ' (automatic)'}`,
    )
    return this.clientInfo(client)
  }

  forgetClient(id: string): void {
    const client = this.clients.get(id)
    if (!client) return
    this.clients.delete(id)
    this.emitClients()
  }

  deskHistoryEntries(): DeskHistoryEntry[] {
    return [...this.deskHistory]
      .sort(
        (a, b) =>
          (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0) ||
          a.host.localeCompare(b.host),
      )
      .map((entry) => ({ ...entry }))
  }

  setDeskAutoConnect(
    host: string,
    port: number,
    autoConnect: boolean,
  ): DeskHistoryEntry {
    const entry = this.deskHistory.find(
      (candidate) => candidate.host === host && candidate.port === port,
    )
    if (!entry) throw new BadRequestError(`no desk history entry for ${host}:${port}`)
    if (autoConnect) {
      for (const candidate of this.deskHistory) {
        candidate.autoConnect = candidate === entry
      }
    } else {
      entry.autoConnect = false
    }
    this.persistHistory()
    this.events.onLog?.(
      'info',
      `${host}:${port} auto-connect ${autoConnect ? 'enabled' : 'disabled'}`,
    )
    return { ...entry }
  }

  removeDeskHistory(host: string, port: number): boolean {
    const index = this.deskHistory.findIndex(
      (entry) => entry.host === host && entry.port === port,
    )
    if (index < 0) return false
    this.deskHistory.splice(index, 1)
    this.persistHistory()
    return true
  }

  private async connectInitialDesk(): Promise<void> {
    const auto = this.deskHistory
      .filter((entry) => entry.autoConnect)
      .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))[0]

    if (auto) {
      this.config.deskMode = 'live'
      this.config.deskHost = auto.host
      this.config.deskPort = auto.port
      await this.connectDesk(false)
      return
    }

    if (this.config.deskMode === 'demo') {
      await this.connectDesk(false)
      return
    }

    this.linkState = 'offline'
    this.message = 'No auto-connect desk. Choose one from the Proxy page.'
    this.emitStatus()
  }

  private rememberDesk(identity: DeskIdentity): void {
    if (this.config.deskMode !== 'live') return
    const entry = this.deskHistory.find(
      (candidate) =>
        candidate.host === this.config.deskHost &&
        candidate.port === this.config.deskPort,
    )
    if (entry) {
      entry.name = identity.name
      entry.model = identity.model
      entry.lastConnectedAt = Date.now()
    } else {
      this.deskHistory.push({
        host: this.config.deskHost,
        port: this.config.deskPort,
        autoConnect: false,
        name: identity.name,
        model: identity.model,
        lastConnectedAt: Date.now(),
      })
    }
    this.persistHistory()
  }

  private persistHistory(): void {
    try {
      this.options.onHistoryChange?.(
        this.deskHistory.map((entry) => ({ ...entry })),
      )
    } catch (error) {
      this.events.onLog?.(
        'warn',
        `could not persist desk history: ${errorMessage(error)}`,
      )
    }
  }

  private retryState(): DeskRetryState | null {
    if (!this.retryAt) return null
    return {
      attempt: this.retryAttempt,
      delayMs: this.retryDelayMs,
      nextRetryAt: this.retryAt,
    }
  }

  async reconnect(
    mode: DeskMode,
    host?: string,
    port?: number,
  ): Promise<XRemoteStatus> {
    if (mode === 'live') {
      const trimmed = host?.trim()
      if (!trimmed) throw new BadRequestError('a desk host is required')
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
        throw new BadRequestError('desk port must be between 1 and 65535')
      }
      this.config.deskMode = 'live'
      this.config.deskHost = trimmed
      this.config.deskPort = port ?? 10023
    } else {
      this.config.deskMode = 'demo'
      this.config.deskHost = ''
      this.config.deskPort = 10023
    }

    this.clearReconnect()
    await this.connectDesk(false)
    return this.status()
  }

  /**
   * Run one API/OSC request on behalf of a role. Queries return the desk's
   * answer; writes return null after the message is on its way.
   */
  async execute(
    role: Role,
    address: string,
    args: ParamArg[],
    query: boolean,
    timeoutMs = 1200,
  ): Promise<ParamEntry | null> {
    if (!address.startsWith('/')) {
      throw new BadRequestError('OSC address must start with "/"')
    }
    if (address.startsWith('/meters')) {
      throw new BadRequestError('meter subscriptions are handled by the proxy')
    }
    if (address === '/xremote') {
      throw new BadRequestError('/xremote is handled by the proxy')
    }
    if (isLocalAddress(address)) {
      throw new BadRequestError('that address is reserved by Mixer Maestro')
    }

    const { args: oscArgs, types } = fromParamArgs(args)

    if (query) {
      if (oscArgs.length > 0) {
        throw new BadRequestError('a query cannot carry arguments')
      }
      if (accessFor(address, oscArgs) !== 'read') {
        throw new BadRequestError(`${address} is not a read-only parameter`)
      }
      const native = this.adapter.toNative(address, oscArgs)
      if (!native) {
        throw new BadRequestError(
          `${address} is not supported by the ${this.adapter.profile.name} adapter`,
        )
      }

      // The Xremote stream keeps this store current. Answer cached reads
      // immediately instead of making every controller sync wait for a desk
      // round-trip; fall back to the desk for paths outside the mirror.
      const cached = this.store.get(address)
      if (cached) {
        const entry = toParamEntry(cached)
        if (entry) return entry
      }

      const message = await this.queryDesk(native.address, { timeoutMs })
      const canonical = this.adapter.toCanonical(message)
      return canonical ? toParamEntry(canonical) : null
    }

    const { allowed, access } = checkAccess(role, address, oscArgs)
    if (!allowed) throw new PolicyError(explainDenied(role, access))

    const native = this.adapter.toNative(address, oscArgs)
    if (!native) {
      throw new BadRequestError(
        `${address} is not supported by the ${this.adapter.profile.name} adapter`,
      )
    }

    const desk = this.requireDesk()
    desk.send(native.address, native.args, native.types ?? types)

    // The X32 does not echo a write back to the socket that sent it. Mirror
    // single-value setters into the store immediately so web clients and other
    // downstream controllers see the change without waiting for an echo.
    // Action commands (scene load, save, transport) have no parameter value.
    if (
      (this.adapter.profile.id === 'x32' || this.adapter.profile.id === 'xair') &&
      oscArgs.length === 1 &&
      !isAction(address, [])
    ) {
      this.handleParam({ address, args: [...oscArgs], types })
    }
    return null
  }

  /**
   * Read a value and return the desk's OSC message unchanged. This keeps
   * values the UI/model layer cannot represent, such as the NaN floats the X32
   * uses for unused FX parameters, available to third-party controllers.
   */
  private async queryRaw(
    address: string,
    args: ParamArg[],
    timeoutMs: number,
  ): Promise<OscMessage> {
    const { args: oscArgs, types } = fromParamArgs(args)
    if (oscArgs.length > 0) {
      throw new BadRequestError('a query cannot carry arguments')
    }
    if (accessFor(address, oscArgs) !== 'read') {
      throw new BadRequestError(`${address} is not a read-only parameter`)
    }
    const native = this.adapter.toNative(address, oscArgs)
    if (!native) {
      throw new BadRequestError(
        `${address} is not supported by the ${this.adapter.profile.name} adapter`,
      )
    }

    const cached = this.store.get(address)
    if (cached) return cached

    const message = await this.queryDesk(native.address, {
      timeoutMs,
      args: native.args,
      types: native.types ?? types,
    })
    return this.adapter.toCanonical(message) ?? message
  }

  wledConfig(): WledConfig {
    return this.wled.configValue()
  }

  wledStatus(): WledStatus {
    return this.wled.status()
  }

  setWledConfig(value: unknown): WledConfig {
    const config = normalizeWledConfig(value)
    this.config.wled = config
    const applied = this.wled.setConfig(config)
    this.syncMeterBanks()
    return applied
  }

  testWled(): void {
    this.wled.test()
  }

  refresh(): { started: boolean; message: string } {
    if (this.refreshRunning) {
      return { started: false, message: 'a refresh is already running' }
    }
    if (this.linkState !== 'ready' || !this.desk) {
      return { started: false, message: 'the desk is not connected' }
    }
    void this.runRefresh()
    return { started: true, message: 'refresh started' }
  }

  private async bindUdp(): Promise<void> {
    const targets =
      this.config.oscListeners.length > 0
        ? this.config.oscListeners.map((entry) =>
            parseHostPort(entry, this.config.oscPort),
          )
        : [parseHostPort(listenerString(this.config.oscHost, this.config.oscPort), this.config.oscPort)]

    try {
      for (const target of targets) {
        const family = isIPv6(target.host) ? 'udp6' : 'udp4'
        const socket = dgram.createSocket(family)

        socket.on('message', (data, remote) => {
          this.onClientPacket(data, remote, socket)
        })
        socket.on('error', (error) => {
          // A controller that closes its discovery socket immediately can make
          // the kernel report the reply as ICMP port-unreachable. That is a
          // downstream client problem, not a lost desk connection.
          const code = (error as NodeJS.ErrnoException).code
          if (
            code === 'ECONNREFUSED' ||
            code === 'EHOSTUNREACH' ||
            code === 'ENETUNREACH'
          ) {
            this.events.onLog?.(
              'debug',
              `UDP client send failed: ${error.message}`,
            )
            return
          }
          this.events.onLog?.('error', `UDP listener error: ${error.message}`)
          this.message = `UDP listener error: ${error.message}`
          this.linkState = 'error'
          this.emitStatus()
        })

        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => {
            reject(
              new Error(
                `cannot listen for OSC on ${target.host}:${target.port}: ${error.message}`,
              ),
            )
          }
          socket.once('error', onError)
          socket.bind(
            {
              port: target.port,
              address: target.host,
              exclusive: true,
              ...(family === 'udp6' ? { ipv6Only: false } : {}),
            },
            () => {
              socket.off('error', onError)
              const info = socket.address()
              this.events.onLog?.(
                'info',
                `OSC proxy listening on udp://${formatAddress(info.address)}:${info.port}`,
              )
              resolve()
            },
          )
        })

        this.udpSockets.push(socket)
        if (!this.udp) this.udp = socket
      }
    } catch (error) {
      for (const socket of this.udpSockets) {
        try {
          socket.close()
        } catch {
          // already closed
        }
      }
      this.udpSockets = []
      this.udp = null
      throw error
    }
  }

  private async connectDesk(isRetry = false): Promise<void> {
    this.clearReconnect()
    if (!isRetry) {
      this.retryAttempt = 0
      this.retryDelayMs = 0
    }
    this.retryAt = null
    this.stopDesk()
    const generation = ++this.generation

    this.linkState = 'connecting'
    this.connectedAt = null
    this.identity = null
    this.refreshProgress = null
    this.message =
      this.config.deskMode === 'demo'
        ? 'Starting demo desk…'
        : `Connecting to ${this.config.deskHost}:${this.config.deskPort}…`
    this.emitStatus()

    const callbacks = {
      onParam: (message: OscMessage) => {
        if (generation !== this.generation) return
        const canonical = this.adapter.toCanonical(message)
        if (canonical) this.handleParam(canonical)
      },
      onMeter: (bank: number, values: number[], raw: Uint8Array) => {
        if (generation !== this.generation) return
        this.handleMeter(bank, values, raw)
      },
      onFatal: (reason: string) => {
        if (generation !== this.generation) return
        this.handleFatal(reason)
      },
      onLog: (level: 'debug' | 'info' | 'warn', text: string) => {
        this.events.onLog?.(level, text)
      },
    }

    let desk: DeskTransport
    if (this.config.deskMode === 'demo') {
      desk = new DemoDesk(callbacks, this.config.meterBanks)
    } else if (this.config.mixer === 'sq') {
      desk = new SqDesk(
        {
          host: this.config.deskHost,
          port: this.config.deskPort,
        },
        callbacks,
      )
    } else {
      desk = new Desk(
        {
          host: this.config.deskHost,
          port: this.config.deskPort,
          xremoteIntervalMs: this.config.xremoteIntervalMs,
          meterIntervalMs: this.config.meterIntervalMs,
          meterBanks: this.config.meterBanks,
          identityPath: this.adapter.profile.identityPath ?? '/xinfo',
          parseIdentity: (args) => this.adapter.parseIdentity(args),
          subscriptionPath: (localPort) =>
            this.adapter.subscription(localPort).address,
          healthPath: this.adapter.health().address,
          supportsMeters: this.adapter.profile.capabilities.meters,
          meterFormat: this.adapter.profile.meterFormat ?? 'x32',
        },
        callbacks,
      )
    }

    this.desk = desk

    try {
      const identity = await desk.start()
      if (generation !== this.generation) {
        desk.stop()
        return
      }

      this.identity = identity
      this.linkState = 'ready'
      this.syncMeterBanks()
      this.connectedAt = Date.now()
      this.retryAttempt = 0
      this.retryDelayMs = 0
      this.retryAt = null
      this.message =
        this.config.deskMode === 'demo'
          ? 'Demo desk — no hardware connected'
          : `${identity.model} ${identity.name} — proxying Xremote`
      this.rememberDesk(identity)
      this.emitStatus()
      this.emitClientsSoon()

      if (this.config.snapshotOnStart) {
        void this.runRefresh()
      }
      if (this.config.refreshIntervalSeconds > 0) {
        this.refreshTimer = setInterval(
          () => this.refresh(),
          this.config.refreshIntervalSeconds * 1000,
        )
      }
    } catch (error) {
      if (generation !== this.generation) {
        desk.stop()
        return
      }
      desk.stop()
      if (this.desk === desk) this.desk = null
      this.linkState = 'error'
      this.message =
        error instanceof Error ? error.message : String(error)
      this.events.onLog?.('error', this.message)
      this.emitStatus()
      this.scheduleReconnect()
    }
  }

  private handleFatal(reason: string): void {
    const desk = this.desk
    this.desk = null
    desk?.stop()
    this.linkState = 'error'
    this.message = reason
    this.events.onLog?.('warn', reason)
    this.emitStatus()
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return
    this.retryAttempt += 1
    this.retryDelayMs = Math.min(
      30_000,
      1_000 * 2 ** Math.max(0, this.retryAttempt - 1),
    )
    this.retryAt = Date.now() + this.retryDelayMs
    this.events.onLog?.(
      'warn',
      `desk retry ${this.retryAttempt} in ${Math.round(this.retryDelayMs / 1000)}s`,
    )
    this.emitStatus()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.retryAt = null
      if (!this.stopping) void this.connectDesk(true)
    }, this.retryDelayMs)
  }

  private handleParam(message: OscMessage): void {
    if (message.address.startsWith('/meters')) return
    if (message.address === 'node' || message.address === '/node') {
      this.forwardShowDump(message)
      return
    }
    if (!this.store.set(message)) return

    const entry = toParamEntry(message)
    if (entry) {
      this.events.onParam(entry)
      for (const listener of this.paramListeners) {
        try {
          listener(entry)
        } catch (error) {
          this.events.onLog?.(
            'warn',
            `parameter listener failed: ${errorMessage(error)}`,
          )
        }
      }
    }

    if (!this.hasSubscribers()) return
    let packet: Uint8Array
    try {
      packet = encodeMessage(message)
    } catch {
      return
    }
    for (const client of this.clients.values()) {
      if (client.subscribed) this.udpSend(client, packet)
    }
  }

  private handleMeter(bank: number, values: number[], raw: Uint8Array): void {
    this.wled.update(bank, values)
    this.events.onMeter({ bank, values })

    let packet: Uint8Array | null = null
    for (const client of this.clients.values()) {
      if (!client.meters.has(bank)) continue
      if (!packet) {
        try {
          packet = encodeMessage({
            address: `/meters/${bank}`,
            args: [raw],
            types: 'b',
          })
        } catch {
          return
        }
      }
      this.udpSend(client, packet)
    }
  }

  private hasSubscribers(): boolean {
    for (const client of this.clients.values()) {
      if (client.subscribed) return true
    }
    return false
  }

  private onClientPacket(
    data: Buffer,
    remote: dgram.RemoteInfo,
    socket: dgram.Socket,
  ): void {
    if (this.stopping) return

    const ip = normalizeIp(remote.address)
    const id = `${ip}:${remote.port}`
    let client = this.clients.get(id)

    if (!client) {
      if (this.clients.size >= this.config.maxUdpClients) {
        this.events.onLog?.(
          'warn',
          `refusing UDP client ${id}: client limit reached`,
        )
        return
      }
      client = this.createClient(id, ip, remote.port)
      this.clients.set(id, client)
      this.emitClientsSoon()
      this.events.onLog?.('info', `UDP client ${id} connected as ${client.role}`)
    }

    client.sendIp = remote.address
    client.udp = socket
    client.lastSeen = Date.now()
    client.packets += 1
    if (!this.takeClientToken(client)) return

    let messages: OscMessage[]
    try {
      messages = decodePacket(new Uint8Array(data))
    } catch (error) {
      this.events.onLog?.(
        'debug',
        `malformed OSC packet from ${client.id}: ${errorMessage(error)}`,
      )
      this.sendError(client, 'malformed OSC packet')
      return
    }
    if (messages.length > 256) {
      this.sendError(client, 'too many OSC messages in one packet')
      return
    }

    for (const message of messages) {
      void this.handleClientMessage(client, message)
    }
  }

  private createClient(id: string, ip: string, port: number): UdpClient {
    const acl = this.matchAcl(ip)
    const client: UdpClient = {
      id,
      ip,
      sendIp: ip,
      port,
      since: Date.now(),
      lastSeen: Date.now(),
      packets: 0,
      writes: 0,
      blocked: 0,
      subscribed: false,
      meters: new Set(),
      batchMeters: new Map(),
      aclRole: acl?.role ?? this.config.defaultRole,
      aclLabel: acl?.label,
      role: acl?.role ?? this.config.defaultRole,
      label: acl?.label ?? `udp ${ip}`,
      tokens: CLIENT_BURST,
      lastRefill: Date.now(),
      lastRateWarn: 0,
    }
    const override = this.overrides.get(id)
    if (override) client.override = override
    this.applyClientRole(client)
    return client
  }

  private async handleClientMessage(
    client: UdpClient,
    message: OscMessage,
  ): Promise<void> {
    const address = message.address

    if (
      address === '/showdump' &&
      (this.adapter.profile.id === 'x32' || this.adapter.profile.id === 'xair')
    ) {
      this.handleShowDump(client)
      return
    }

    // /node is a read-only text query even though it carries a string path.
    // Mixing Station and X32-Edit use it heavily during their initial sync.
    if (
      (this.adapter.profile.id === 'x32' || this.adapter.profile.id === 'xair') &&
      (address === '/node' || address.startsWith('/node/'))
    ) {
      await this.handleNodeQuery(client, message)
      return
    }

    if (address === '/xremote') {
      if (!client.subscribed) this.subscribeClient(client)
      return
    }

    // Answer identity from the cached desk identity. Discovery clients use a
    // short timeout and must not wait for another desk round-trip.
    if (address === '/xinfo' && (await this.answerIdentity(client))) return
    if (address === '/status' && (await this.answerStatus(client))) return

    if (address === '/meters' || address.startsWith('/meters/')) {
      this.handleMeterSubscription(client, message)
      return
    }

    // Polling and batch subscriptions are read-side features used by X32-Mix
    // and other controllers instead of /xremote. They are safe for every role;
    // keep the console subscription on the proxy socket and let the normal
    // /xremote fan-out deliver changes.
    if (SUBSCRIPTION_CONTROLS.has(address)) {
      if (!this.desk) {
        this.sendError(client, 'the desk is not connected')
        return
      }
      try {
        this.desk.send(address, message.args, message.types)
      } catch (error) {
        this.sendError(client, errorMessage(error))
        return
      }

      // /batchsubscribe and /formatsubscribe name meter paths explicitly, for
      // example: /batchsubscribe "mtrs" "/meters/1" 0 0 0
      // Route those banks to this client even though it never sent /meters.
      const banks = meterBanksIn(message.args)
      if (address === '/unsubscribe') {
        for (const bank of banks) client.meters.delete(bank)
        for (const name of subscriptionNames(message.args)) {
          const named = client.batchMeters.get(name)
          if (!named) continue
          for (const bank of named) client.meters.delete(bank)
          client.batchMeters.delete(name)
        }
      } else {
        client.subscribed = true
        for (const bank of banks) client.meters.add(bank)
        const name = subscriptionNames(message.args)[0]
        if (name && banks.length > 0) {
          client.batchMeters.set(name, new Set(banks))
        }
      }
      this.syncMeterBanks()
      this.emitClientsSoon()
      return
    }

    if (isLocalAddress(address)) {
      this.handleLocal(client, message)
      return
    }

    const args = toParamArgs(message)
    if (!args) {
      this.sendError(client, `unsupported argument types for ${address}`)
      return
    }

    const access = accessFor(address, message.args)
    const verdict = checkAccess(client.role, address, message.args)
    if (!verdict.allowed) {
      client.blocked += 1
      this.sendError(client, explainDenied(client.role, verdict.access))
      return
    }

    if (access === 'read') {
      try {
        const reply = await this.queryRaw(address, args, 1200)
        this.sendMessage(client, reply)
      } catch (error) {
        const reason = errorMessage(error)
        this.events.onLog?.(
          'warn',
          `read ${address} for ${client.id} failed: ${reason}`,
        )
        this.sendError(client, reason)
      }
      return
    }

    try {
      await this.execute(client.role, address, args, false)
      client.writes += 1
    } catch (error) {
      this.sendError(client, errorMessage(error))
    }
  }

  private async handleNodeQuery(
    client: UdpClient,
    message: OscMessage,
  ): Promise<void> {
    const fromAddress = message.address.startsWith('/node/')
      ? [message.address.slice('/node/'.length)]
      : []
    const fromArgs = message.args.filter(
      (arg): arg is string => typeof arg === 'string',
    )
    const paths = (fromAddress.length > 0 ? fromAddress : fromArgs)
      .map((path) => path.trim())
      .filter(Boolean)

    if (paths.length === 0) {
      this.sendError(client, 'usage: /node <path>')
      return
    }

    const desk = this.desk
    if (this.linkState !== 'ready' || !desk) {
      this.sendError(client, 'the desk is not connected')
      return
    }

    await Promise.all(
      paths.map(async (path) => {
        try {
          const reply = await desk.queryNode(path, { timeoutMs: 500 })
          this.sendMessage(client, reply)
        } catch (error) {
          const reason = errorMessage(error)
          this.events.onLog?.(
            'warn',
            `node query /node/${path} for ${client.id} failed: ${reason}`,
          )
          this.sendError(client, reason)
        }
      }),
    )
  }

  private handleShowDump(client: UdpClient): void {
    const desk = this.desk
    if (this.linkState !== 'ready' || !desk) {
      this.sendError(client, 'the desk is not connected')
      return
    }

    this.clearShowDump(client.id)
    const quietTimer = setTimeout(() => this.clearShowDump(client.id), 350)
    quietTimer.unref?.()
    const hardTimer = setTimeout(() => this.clearShowDump(client.id), 3000)
    hardTimer.unref?.()
    this.showDumpTargets.set(client.id, { client, quietTimer, hardTimer })
    this.events.onLog?.('debug', `show dump requested by ${client.id}`)

    try {
      desk.send('/showdump', [], '')
    } catch (error) {
      this.clearShowDump(client.id)
      this.sendError(client, errorMessage(error))
    }
  }

  private clearShowDump(id: string): void {
    const target = this.showDumpTargets.get(id)
    if (!target) return
    clearTimeout(target.quietTimer)
    clearTimeout(target.hardTimer)
    this.showDumpTargets.delete(id)
  }

  /** `/showdump` is a burst of legacy bare "node" lines showing the showfile. */
  private forwardShowDump(message: OscMessage): boolean {
    if (message.address !== 'node' && message.address !== '/node') return false
    const text = message.args.find(
      (arg): arg is string => typeof arg === 'string',
    )
    if (typeof text !== 'string' || !text.startsWith('/-show/')) return false
    if (this.showDumpTargets.size === 0) return false

    let packet: Uint8Array
    try {
      packet = encodeMessage(message, {
        allowBareAddress: message.address === 'node',
      })
    } catch {
      return false
    }

    for (const target of this.showDumpTargets.values()) {
      this.udpSend(target.client, packet)
      clearTimeout(target.quietTimer)
      target.quietTimer = setTimeout(
        () => this.clearShowDump(target.client.id),
        350,
      )
      target.quietTimer.unref?.()
    }
    return true
  }

  private async answerIdentity(client: UdpClient): Promise<boolean> {
    if (
      this.adapter.profile.id !== 'x32' &&
      this.adapter.profile.id !== 'xair'
    ) {
      return false
    }
    const identity = this.identity
    if (this.linkState !== 'ready' || !identity) return false

    const host = await this.advertisedHostFor(client)
    this.sendMessage(
      client,
      entryToMessage({
        address: '/xinfo',
        args: [
          { type: 's', value: host ?? identity.host },
          { type: 's', value: this.advertisedName(identity.name) },
          {
            type: 's',
            value: this.config.advertiseModel || identity.model,
          },
          { type: 's', value: identity.firmware },
        ],
      }),
    )
    return true
  }

  private async answerStatus(client: UdpClient): Promise<boolean> {
    if (
      this.adapter.profile.id !== 'x32' &&
      this.adapter.profile.id !== 'xair'
    ) {
      return false
    }
    const identity = this.identity
    if (this.linkState !== 'ready' || !identity) return false

    let message: OscMessage
    try {
      message = await this.queryDesk('/status', { timeoutMs: 1200 })
    } catch {
      return false
    }

    const host = await this.advertisedHostFor(client)
    this.sendMessage(
      client,
      rewriteStatus(message, host, this.advertisedName(identity.name)),
    )
    return true
  }

  private async advertisedHostFor(client: UdpClient): Promise<string | null> {
    const configured = (this.config.advertiseHost ?? '').trim()
    if (configured) return configured
    const bound = client.udp?.address().address
    if (bound && bound !== '0.0.0.0' && bound !== '::') return bound
    return localAddressFor(client.ip)
  }

  private advertisedName(deskName: string): string {
    const configured = (this.config.advertiseName ?? '').trim()
    if (configured) return configured
    return deskName ? `${deskName} (Proxy)` : 'Mixer Maestro (Proxy)'
  }

  private subscribeClient(client: UdpClient): void {
    client.subscribed = true
    this.emitClientsSoon()

    const messages = this.store.messages()
    for (let index = 0; index < messages.length; index += SNAPSHOT_BUNDLE) {
      const batch = messages.slice(index, index + SNAPSHOT_BUNDLE)
      try {
        this.udpSend(client, encodeBundle(batch, 0))
      } catch (error) {
        this.events.onLog?.(
          'warn',
          `snapshot to ${client.id} failed: ${errorMessage(error)}`,
        )
        return
      }
    }
    this.events.onLog?.(
      'debug',
      `UDP client ${client.id} subscribed to Xremote (${messages.length} cached parameters)`,
    )
  }

  private handleMeterSubscription(client: UdpClient, message: OscMessage): void {
    const first = message.args[0]
    let bank: number | null = null

    if (typeof first === 'string') {
      const match = /^\/meters\/(\d+)$/.exec(first)
      if (match) bank = Number(match[1])
    } else if (typeof first === 'number' && Number.isInteger(first)) {
      bank = first
    } else if (message.args.length === 0) {
      // Some controllers send /meters/4 with no argument instead of /meters
      // "/meters/4"; a bare /meters means bank 0.
      const match = /^\/meters\/(\d+)$/.exec(message.address)
      bank = match ? Number(match[1]) : 0
    }

    if (bank === null || bank < 0 || bank > MAX_METER_BANK) {
      this.sendError(
        client,
        `meter bank must be /meters/0 through /meters/${MAX_METER_BANK}`,
      )
      return
    }

    client.meters.add(bank)
    // A controller that asks for meter streams is an active client; let it
    // receive parameter fan-out too. Mixing Station uses /meters without
    // sending /xremote on some platforms.
    client.subscribed = true
    this.syncMeterBanks()
    this.emitClientsSoon()
  }

  /** Keep the desk subscription equal to the union of UI and client banks. */
  private syncMeterBanks(): void {
    const banks = new Set<number>(this.config.meterBanks)
    for (const bank of this.wled.requiredBanks()) banks.add(bank)
    for (const client of this.clients.values()) {
      for (const bank of client.meters) banks.add(bank)
    }
    this.desk?.setMeterBanks(banks)
  }

  private handleLocal(client: UdpClient, message: OscMessage): void {
    const command = message.address.slice('/mixer-maestro'.length) || '/'
    const first = message.args[0]

    if (command === '/login') {
      if (typeof first !== 'string') {
        this.sendError(client, 'usage: /mixer-maestro/login <token>')
        return
      }
      const result = this.auth.login(first, client.ip)
      if (!result.ok) {
        if (result.error === 'rate') {
          this.sendError(client, 'too many failed logins; try again later')
        } else {
          this.sendError(client, 'invalid token')
        }
        return
      }
      client.tokenRole = result.user.role
      client.tokenLabel = `user ${result.user.name}`
      this.applyClientRole(client)
      this.emitClientsSoon()
      this.reply(client, '/mixer-maestro/role', [client.role])
      this.events.onLog?.(
        'info',
        `UDP client ${client.id} authenticated as ${result.user.name} (${client.role})`,
      )
      return
    }

    if (command === '/logout') {
      delete client.tokenRole
      delete client.tokenLabel
      this.applyClientRole(client)
      this.emitClientsSoon()
      this.reply(client, '/mixer-maestro/role', [client.role])
      return
    }

    if (command === '/whoami' || command === '/role') {
      this.reply(client, '/mixer-maestro/role', [client.role, client.label])
      return
    }

    this.sendError(client, `unknown mixer-maestro command: ${command}`)
  }

  private reply(client: UdpClient, address: string, values: string[]): void {
    let packet: Uint8Array
    try {
      packet = encodeMessage({
        address,
        args: values,
        types: 's'.repeat(values.length),
      })
    } catch {
      return
    }
    this.udpSend(client, packet)
  }

  private sendError(client: UdpClient, message: string): void {
    this.reply(client, '/mixer-maestro/error', [message.slice(0, 300)])
  }

  private sendMessage(client: UdpClient, message: OscMessage): void {
    try {
      this.udpSend(
        client,
        encodeMessage(message, {
          // X32 /node replies use the legacy bare address "node".
          allowBareAddress: message.address === 'node',
        }),
      )
    } catch {
      // Response could not be encoded; the client will time out.
    }
  }

  private udpSend(client: UdpClient, packet: Uint8Array): void {
    if (client.ws) {
      if (client.ws.readyState === 1) {
        try {
          client.ws.send(Buffer.from(packet), { binary: true })
        } catch {
          // The socket is closing.
        }
      }
      return
    }
    const udp = client.udp ?? this.udp
    if (!udp) return
    udp.send(packet, client.port, client.sendIp, (error) => {
      if (error) {
        this.events.onLog?.(
          'debug',
          `send to ${client.id} failed: ${error.message}`,
        )
      }
    })
  }

  private applyClientRole(client: UdpClient): void {
    client.role =
      client.override ?? client.tokenRole ?? client.aclRole
    client.label =
      client.tokenLabel ?? client.aclLabel ?? `udp ${client.ip}`
  }

  private matchAcl(ip: string): AclRule | null {
    for (const matcher of this.aclMatchers) {
      if (matcher.family === 'ipv4' && ip.includes(':')) continue
      try {
        if (matcher.list.check(ip, matcher.family)) return matcher.rule
      } catch {
        // Address family mismatch; try the next rule.
      }
    }
    return null
  }

  private clientInfo(client: UdpClient): ClientInfo {
    return {
      id: client.id,
      ip: client.ip,
      port: client.port,
      role: client.role,
      label: client.label,
      subscribed: client.subscribed,
      meters: [...client.meters].sort((a, b) => a - b),
      since: client.since,
      lastSeen: client.lastSeen,
      packets: client.packets,
      writes: client.writes,
      blocked: client.blocked,
    }
  }

  private emitStatus(): void {
    this.events.onStatus(this.status())
  }

  private emitClientsSoon(): void {
    if (this.clientsTimer) return
    this.clientsTimer = setTimeout(() => {
      this.clientsTimer = null
      this.emitClients()
    }, 150)
  }

  private emitClients(): void {
    this.events.onClients(this.clientsInfo(), this.policyInfo())
  }

  private takeClientToken(client: UdpClient): boolean {
    const now = Date.now()
    const elapsed = Math.max(0, now - client.lastRefill) / 1000
    client.lastRefill = now
    client.tokens = Math.min(
      CLIENT_BURST,
      client.tokens + elapsed * CLIENT_RATE,
    )
    if (client.tokens >= 1) {
      client.tokens -= 1
      return true
    }
    client.blocked += 1
    if (now - client.lastRateWarn > 5000) {
      client.lastRateWarn = now
      this.events.onLog?.('warn', `rate-limiting client ${client.id}`)
    }
    return false
  }

  private sweepClients(): void {
    const cutoff = Date.now() - this.config.clientTtlSeconds * 1000
    let changed = false
    for (const [id, client] of this.clients) {
      if (client.lastSeen >= cutoff) continue
      this.clearShowDump(id)
      try {
        client.ws?.close(1001, 'client timeout')
      } catch {
        // already closed
      }
      this.clients.delete(id)
      changed = true
      this.events.onLog?.('info', `UDP client ${id} timed out`)
    }
    if (changed) {
      this.syncMeterBanks()
      this.emitClients()
    }
  }

  private async runRefresh(): Promise<void> {
    if (this.refreshRunning) return
    const desk = this.desk
    if (!desk || this.linkState !== 'ready') return
    const generation = this.generation

    this.refreshRunning = true
    const addresses = this.adapter.refreshPlan()
    this.refreshProgress = {
      running: true,
      done: 0,
      total: addresses.length,
    }
    this.emitStatus()

    let next = 0
    let done = 0
    let lastEmit = 0
    const total = addresses.length

    const worker = async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= addresses.length) return
        if (generation !== this.generation) return
        const address = addresses[index]
        try {
          const message = await desk.query(address, { timeoutMs: 900 })
          if (generation !== this.generation) return
          // The live transport already feeds replies through onParam; the demo
          // transport answers queries directly, so apply both here. The store
          // de-duplicates the live case.
          const canonical = this.adapter.toCanonical(message)
          if (canonical) this.handleParam(canonical)
        } catch {
          // Missing parameters are normal; the store simply keeps no value.
        }
        done += 1
        if (generation !== this.generation) return
        if (done === total || Date.now() - lastEmit > 250) {
          lastEmit = Date.now()
          this.refreshProgress = { running: true, done, total }
          this.emitStatus()
        }
      }
    }

    const workers = Math.min(16, addresses.length)
    await Promise.all(Array.from({ length: workers }, () => worker()))

    if (generation !== this.generation) {
      this.refreshRunning = false
      return
    }

    this.refreshProgress = null
    this.refreshRunning = false
    this.emitStatus()
    this.events.onLog?.(
      'info',
      `mirrored ${this.store.size} parameters from the desk`,
    )
  }

  private requireDesk(): DeskTransport {
    if (this.linkState !== 'ready' || !this.desk) {
      throw new DeskOfflineError('the desk is not connected')
    }
    return this.desk
  }

  private async queryDesk(
    address: string,
    options: { timeoutMs: number; args?: OscArgument[]; types?: string },
  ): Promise<OscMessage> {
    try {
      return await this.requireDesk().query(address, options)
    } catch (error) {
      if (error instanceof DeskOfflineError) throw error
      throw new DeskOfflineError(errorMessage(error))
    }
  }

  private stopDesk(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
    this.refreshRunning = false
    this.refreshProgress = null
    const desk = this.desk
    this.desk = null
    desk?.stop()
    this.linkState = 'offline'
    this.identity = null
    this.connectedAt = null
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private clearTimers(): void {
    this.clearReconnect()
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    if (this.clientsTimer) clearTimeout(this.clientsTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.sweepTimer = null
    this.clientsTimer = null
    this.refreshTimer = null
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

/** Meter paths named inside /batchsubscribe or /formatsubscribe arguments. */
function meterBanksIn(args: OscArgument[]): number[] {
  const banks = new Set<number>()
  for (const arg of args) {
    if (typeof arg !== 'string') continue
    const match = /^\/meters\/(\d+)$/.exec(arg)
    if (!match) continue
    const bank = Number(match[1])
    if (bank >= 0 && bank <= MAX_METER_BANK) banks.add(bank)
  }
  return [...banks]
}

/** Rewrite the desk address (and optional name) in an X32 /status reply. */
function rewriteStatus(
  message: OscMessage,
  host: string | null,
  name: string,
): OscMessage {
  const args = [...message.args]
  const ipIndex = args.findIndex(
    (arg) => typeof arg === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(arg),
  )
  if (ipIndex < 0) return message
  if (host) args[ipIndex] = host
  if (name && typeof args[ipIndex + 1] === 'string') {
    args[ipIndex + 1] = name
  }
  return { address: message.address, args, types: message.types }
}

/** Named batch subscription labels (e.g. "mtrs") in a subscription message. */
function subscriptionNames(args: OscArgument[]): string[] {
  const names: string[] = []
  for (const arg of args) {
    if (typeof arg !== 'string') continue
    const value = arg.trim()
    if (!value || value === '*' || value.startsWith('/meters/')) continue
    names.push(value)
  }
  return names
}

function listenerString(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
}

function formatAddress(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}

/**
 * Advertise the proxy address the client can actually reach, not the desk IP
 * stored in `/xinfo`. A UDP connect makes the kernel choose the route source
 * address without sending a packet.
 */
function localAddressFor(remoteIp: string): Promise<string | null> {
  return new Promise((resolve) => {
    const family =
      isIPv6(remoteIp) && !remoteIp.startsWith('::ffff:') ? 'udp6' : 'udp4'
    const socket = dgram.createSocket(family)
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      try {
        socket.close()
      } catch {
        // Socket may already be closed after an error.
      }
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), 500)
    timer.unref?.()
    socket.once('error', () => {
      clearTimeout(timer)
      finish(null)
    })
    try {
      socket.connect(10023, remoteIp, () => {
        clearTimeout(timer)
        const address = socket.address().address
        finish(address && address !== '0.0.0.0' ? address : null)
      })
    } catch {
      clearTimeout(timer)
      finish(null)
    }
  })
}
