import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import {
  buildGraph,
  withoutMutedRoutes,
  withoutSilentRoutes,
} from '../../packages/core/graph.ts'
import { graphToDot } from '../../packages/core/dot.ts'
import type {
  BridgeStatus,
  ClientMessage,
  ConnectionVia,
  ConsoleInfo,
  ConsoleMode,
  FlowGraph,
  MainViewMode,
  ServerMessage,
  Snapshot,
  ProxyStatus,
} from '../../packages/core/types.ts'
import { demoSnapshot } from './demo.ts'
import { scanConsoles } from '../../packages/core/x32/discover.ts'
import type { OscArgument } from '../../packages/core/osc.ts'
import {
  applyMeterPacket,
  createMeterState,
  meterSnapshot,
} from '../../packages/core/x32/meters.ts'
import { updateActivity } from '../../packages/core/x32/activity.ts'
import { isZip, parseScene, scenesInZip } from '../../packages/core/x32/scene.ts'
import { X32Client } from '../../packages/core/x32/client.ts'
import { parseSnapshot } from '../../packages/core/x32/parse.ts'
import { planAddresses } from '../../packages/core/x32/plan.ts'

const PORT = Number(process.env.FLOWS_PORT ?? process.env.BRIDGE_PORT ?? 8090)
const HOST = process.env.FLOWS_HOST?.trim() || '127.0.0.1'
const DEFAULT_HOST = process.env.X32_HOST
const DEFAULT_X32_PORT = Number(process.env.X32_PORT ?? 10023)
const IMPORT_LIMIT = 25 * 1024 * 1024

function numberValue(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function env(name: string): string | undefined {
  return process.env[`MIXER_MAESTRO_${name}`] ?? process.env[`XREMOTE_${name}`]
}

function readProxyConfig(): Record<string, unknown> {
  const configPath =
    process.env.MIXER_MAESTRO_CONFIG ??
    process.env.XREMOTE_CONFIG ??
    'mixer-maestro.config.json'
  if (!existsSync(configPath)) return {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const PROXY_FILE = readProxyConfig()
const CONFIGURED_OSC_HOST =
  typeof PROXY_FILE.oscHost === 'string'
    ? PROXY_FILE.oscHost.trim()
    : ''
const PROXY_HOST =
  env('PROXY_HOST')?.trim() ||
  (CONFIGURED_OSC_HOST &&
  CONFIGURED_OSC_HOST !== '0.0.0.0' &&
  CONFIGURED_OSC_HOST !== '::'
    ? CONFIGURED_OSC_HOST
    : '127.0.0.1')
const PROXY_OSC_PORT = numberValue(
  env('PROXY_OSC_PORT') ?? env('OSC_PORT') ?? PROXY_FILE.oscPort,
  10023,
)
const PROXY_WEB_PORT = numberValue(
  env('PROXY_WEB_PORT') ?? env('WEB_PORT') ?? PROXY_FILE.webPort,
  8091,
)
const PROXY_URL = (
  env('PROXY_URL')?.trim() || `http://${PROXY_HOST}:${PROXY_WEB_PORT}`
).replace(/\/+$/, '')

async function fetchProxyStatus(timeoutMs = 1400): Promise<ProxyStatus> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${PROXY_URL}/proxy/api/health`, {
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = (await response.json()) as Record<string, unknown>
    const state =
      body.state === 'connecting' ||
      body.state === 'ready' ||
      body.state === 'error' ||
      body.state === 'offline'
        ? body.state
        : undefined
    return {
      reachable: true,
      state,
      mode: body.mode === 'demo' ? 'demo' : 'live',
      params: numberValue(body.params, 0),
      message: typeof body.message === 'string' ? body.message : undefined,
      url: PROXY_URL,
      oscPort: PROXY_OSC_PORT,
    }
  } catch (error) {
    return {
      reachable: false,
      url: PROXY_URL,
      oscPort: PROXY_OSC_PORT,
      error:
        error instanceof Error && error.name === 'AbortError'
          ? 'timed out'
          : error instanceof Error
            ? error.message
            : String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function waitForProxy(timeoutMs = 6000): Promise<ProxyStatus> {
  const started = Date.now()
  let status = await fetchProxyStatus()
  while (Date.now() - started < timeoutMs) {
    if (status.reachable && status.state === 'ready') return status
    if (status.reachable && status.state === 'error') return status
    await delay(500)
    status = await fetchProxyStatus()
  }
  return status
}

export interface ClientSocket {
  readyState: number
  send(data: string): void
  close(): void
}

interface ConnectTarget {
  mode: ConsoleMode
  host?: string
  port?: number
  via?: ConnectionVia
}

class Bridge {
  private clients = new Set<ClientSocket>()
  private x32: X32Client | null = null
  private snapshot: Snapshot | null = null
  private graph: FlowGraph | null = null
  private status: BridgeStatus = {
    state: 'idle',
    mode: DEFAULT_HOST ? 'live' : 'demo',
    via: 'direct',
    message: DEFAULT_HOST
      ? 'Connecting to the configured console…'
      : 'No console loaded — run Demo, scan, or connect',
  }
  private generation = 0
  private busy = false
  private lastTarget: ConnectTarget = DEFAULT_HOST
    ? {
        mode: 'live',
        host: DEFAULT_HOST,
        port: DEFAULT_X32_PORT,
        via: 'direct',
      }
    : { mode: 'demo' }
  private lastFile: { name: string; text: string; sceneName: string } | null = null
  private autoStarted = false
  private progressAt = 0
  private raw: Map<string, OscArgument[]> | null = null
  private liveConsole: ConsoleInfo | null = null
  private liveWarnings: string[] = []
  private relevant = new Set<string>()
  private changeTimer: NodeJS.Timeout | null = null
  private meterClients = new Set<ClientSocket>()
  private meterState = createMeterState()
  private meterLastSent = 0
  private meterFlush: NodeJS.Timeout | null = null
  private activity = new Map<string, number>()
  private activityLastSent = 0
  private metering = false
  private graphWarnings: string[] = []
  private mainView: MainViewMode = 'auto'

  addClient(ws: ClientSocket) {
    this.clients.add(ws)
    this.send(ws, { type: 'status', status: this.status })
    if (this.graph) this.send(ws, { type: 'snapshot', graph: this.graph })

    if (!this.graph && !this.busy && !this.autoStarted && DEFAULT_HOST) {
      this.autoStarted = true
      void this.connect({
        mode: 'live',
        host: DEFAULT_HOST,
        port: DEFAULT_X32_PORT,
        via: 'direct',
      })
    }
  }

  removeClient(ws: ClientSocket) {
    this.clients.delete(ws)
    this.meterClients.delete(ws)
    this.syncMetering()
  }

  handleMessage(ws: ClientSocket, message: ClientMessage) {
    if (message.type === 'connect') {
      if (message.mode === 'demo') {
        this.lastTarget = { mode: 'demo' }
        void this.connect(this.lastTarget)
      } else if (message.via === 'proxy') {
        this.lastTarget = {
          mode: 'live',
          host: PROXY_HOST,
          port: PROXY_OSC_PORT,
          via: 'proxy',
        }
        void this.connect(this.lastTarget)
      } else {
        const host = (message.host ?? '').trim()
        if (!host) {
          this.send(ws, { type: 'error', message: 'Enter the console IP address or hostname.' })
          return
        }
        const port = message.port ?? DEFAULT_X32_PORT
        this.lastTarget = { mode: 'live', host, port, via: 'direct' }
        void this.connect(this.lastTarget)
      }
      return
    }

    if (message.type === 'refresh') {
      if (this.lastTarget.mode === 'file' && this.lastFile) {
        this.importScene(this.lastFile.text, this.lastFile.name)
      } else {
        void this.connect(this.lastTarget)
      }
      return
    }

    if (message.type === 'disconnect') {
      this.disconnect()
      return
    }

    if (message.type === 'mainView') {
      this.setMainView(message.mode)
      return
    }

    if (message.type === 'metering') {
      if (message.enabled) this.meterClients.add(ws)
      else this.meterClients.delete(ws)
      this.syncMetering()
    }
  }

  disconnect() {
    if (this.status.mode !== 'live') return

    const host = this.status.host
    const via = this.status.via ?? 'direct'
    this.generation += 1
    this.busy = false
    this.stopMonitoring()
    this.x32?.close()
    this.x32 = null
    this.snapshot = null
    this.graph = null
    this.lastTarget = host
      ? {
          mode: 'live',
          host,
          port: via === 'proxy' ? PROXY_OSC_PORT : DEFAULT_X32_PORT,
          via,
        }
      : { mode: 'demo' }

    this.setStatus({
      state: 'idle',
      mode: 'live',
      host,
      via,
      message: host ? `Disconnected from ${host}` : 'Disconnected',
    })
    this.broadcast({ type: 'clear' })
  }

  importScene(text: string, fileName: string): { sceneName: string; graph: FlowGraph } {
    const { snapshot, sceneName } = parseScene(text, fileName)

    this.generation += 1
    this.busy = false
    this.stopMonitoring()
    this.x32?.close()
    this.x32 = null
    this.lastTarget = { mode: 'file' }
    this.lastFile = { name: fileName, text, sceneName }

    this.applySnapshot(snapshot, [])
    this.setStatus({
      state: 'ready',
      mode: 'file',
      via: 'direct',
      message: `Imported ${sceneName} from ${fileName}`,
    })

    if (!this.graph) throw new Error('Import did not produce a graph')
    return { sceneName, graph: this.graph }
  }

  private async connect(target: ConnectTarget) {
    const generation = ++this.generation
    this.busy = true
    this.stopMonitoring()
    const previous = this.x32
    this.x32 = null
    previous?.close()

    try {
      if (target.mode === 'file') {
        if (this.lastFile) this.importScene(this.lastFile.text, this.lastFile.name)
        return
      }

      if (target.mode === 'demo') {
        this.setStatus({
          state: 'connecting',
          mode: 'demo',
          via: 'direct',
          message: 'Building demo console…',
        })
        await delay(180)
        if (generation !== this.generation) return

        const snapshot = demoSnapshot()
        this.applySnapshot(snapshot, [])
        this.setStatus({
          state: 'ready',
          mode: 'demo',
          via: 'direct',
          message: 'Demo console — no hardware connected',
        })
        this.syncMetering()
        return
      }

      const via = target.via ?? 'direct'
      const host = target.host ?? ''
      const port = target.port ?? DEFAULT_X32_PORT

      if (via === 'proxy') {
        this.setStatus({
          state: 'connecting',
          mode: 'live',
          host,
          via,
          message: `Checking Proxy at ${PROXY_URL}…`,
        })

        const proxyStatus = await waitForProxy()
        if (generation !== this.generation) return
        if (!proxyStatus.reachable) {
          throw new Error(
            `Proxy is not reachable at ${PROXY_URL}. Start it, or connect Direct.`,
          )
        }
        if (proxyStatus.state !== 'ready') {
          throw new Error(
            `Proxy is ${proxyStatus.state ?? 'not ready'}${
              proxyStatus.message ? `: ${proxyStatus.message}` : ''
            }`,
          )
        }
      }

      const addresses = planAddresses()
      const addressSet = new Set(addresses)
      const client = new X32Client(host, port)
      this.x32 = client

      const seeded = new Map<string, OscArgument[]>()
      if (via === 'proxy') {
        // The proxy replays its cached parameter store when it receives
        // /xremote. Collect that first so a switch refresh does not repeat the
        // proxy's own desk download one parameter at a time.
        client.onParam = (address, args) => {
          if (addressSet.has(address)) seeded.set(address, args)
        }
      }

      this.setStatus({
        state: 'connecting',
        mode: 'live',
        host,
        via,
        message:
          via === 'proxy'
            ? `Connecting via Proxy (${host}:${port})…`
            : `Connecting to ${host}:${port}…`,
      })

      const identity = await client.connect()
      if (generation !== this.generation) {
        client.close()
        return
      }

      if (via === 'proxy') {
        await collectSnapshot(
          client,
          addressSet,
          seeded.size > 0 ? 350 : 1500,
          seeded,
        )
        if (generation !== this.generation) {
          client.close()
          return
        }
      }

      this.setStatus({
        state: 'downloading',
        mode: 'live',
        host,
        via,
        message:
          via === 'proxy' && seeded.size > 0
            ? `Reading cached parameters from Proxy (${seeded.size}/${addresses.length})…`
            : 'Handshake complete — reading parameters…',
      })

      const pendingAddresses = addresses.filter(
        (address) => !seeded.has(address),
      )
      const { raw: downloaded, missing } = await client.download(
        pendingAddresses,
        (done, total) => {
          const now = Date.now()
          if (now - this.progressAt < 100 && done < total) return
          this.progressAt = now
          const overallDone = seeded.size + done
          this.broadcast({
            type: 'progress',
            done: overallDone,
            total: addresses.length,
          })
          this.setStatus({
            state: 'downloading',
            mode: 'live',
            host,
            via,
            message: `Reading parameters… ${overallDone} / ${addresses.length}`,
          })
        },
      )

      if (generation !== this.generation) {
        client.close()
        return
      }

      const raw = new Map(seeded)
      for (const [address, args] of downloaded) raw.set(address, args)
      if (seeded.size > 0) {
        this.broadcast({
          type: 'progress',
          done: addresses.length - missing.length,
          total: addresses.length,
        })
      }

      const consoleInfo: ConsoleInfo = {
        name: identity.name,
        model: identity.model,
        firmware: identity.firmware,
        host,
        port,
        via,
      }
      const snapshot = parseSnapshot(raw, consoleInfo, 'live', Date.now())
      const warnings =
        missing.length > 0
          ? [
              `${missing.length} of ${addresses.length} parameters did not answer. Missing values default to 0/off; try Refresh.`,
            ]
          : []

      this.raw = raw
      this.liveConsole = consoleInfo
      this.liveWarnings = warnings
      this.relevant = new Set(addresses)
      client.onParam = (address, args) => this.handleParam(address, args)

      this.applySnapshot(snapshot, warnings)
      this.setStatus({
        state: 'ready',
        mode: 'live',
        host,
        via,
        message: `${identity.model} at ${host} — ${
          addresses.length - missing.length
        } parameters read${
          via === 'proxy' ? ' via Proxy' : ''
        } · monitoring changes`,
      })
      this.syncMetering()
    } catch (error) {
      if (generation !== this.generation) return
      const message = error instanceof Error ? error.message : String(error)
      this.stopMonitoring()
      this.x32?.close()
      this.x32 = null
      this.setStatus({
        state: 'error',
        mode: target.mode,
        host: target.host,
        via: target.via ?? 'direct',
        message,
      })
      this.broadcast({ type: 'error', message })
    } finally {
      if (generation === this.generation) this.busy = false
    }
  }

  private handleParam(address: string, args: OscArgument[]) {
    if (
      !this.raw ||
      this.status.mode !== 'live' ||
      !this.relevant.has(address)
    ) {
      return
    }

    const previous = this.raw.get(address)
    if (sameArguments(previous, args)) return

    this.raw.set(address, args)
    if (this.changeTimer) return

    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      this.rebuildFromLive()
    }, 200)
  }

  private rebuildFromLive() {
    if (
      !this.raw ||
      !this.liveConsole ||
      this.status.mode !== 'live' ||
      !this.x32
    ) {
      return
    }

    const snapshot = parseSnapshot(
      this.raw,
      this.liveConsole,
      'live',
      Date.now(),
    )
    this.applySnapshot(snapshot, this.liveWarnings)
  }

  private syncMetering() {
    const wanted =
      this.meterClients.size > 0 &&
      this.status.mode === 'live' &&
      this.status.state === 'ready' &&
      this.x32 !== null

    if (wanted && !this.metering) {
      this.metering = true
      this.meterState = createMeterState()
      this.meterLastSent = 0
      this.activity.clear()
      this.activityLastSent = 0
      this.x32?.startMeters((address, values) =>
        this.onMeterPacket(address, values),
      )
    } else if (!wanted && this.metering) {
      this.metering = false
      this.x32?.stopMeters()
      if (this.meterFlush) {
        clearTimeout(this.meterFlush)
        this.meterFlush = null
      }
    }
  }

  private onMeterPacket(address: string, values: number[]) {
    if (!this.metering || this.meterClients.size === 0) return
    if (!applyMeterPacket(this.meterState, address, values)) return

    const now = Date.now()
    if (this.graph) {
      updateActivity(this.graph, this.meterState, this.activity, now)
    }
    if (now - this.activityLastSent >= 500) {
      this.sendActivity(now)
    }

    const elapsed = now - this.meterLastSent
    if (elapsed >= 45) {
      this.sendMeterFrame()
    } else if (!this.meterFlush) {
      this.meterFlush = setTimeout(
        () => {
          this.meterFlush = null
          this.sendMeterFrame()
        },
        Math.max(1, 45 - elapsed),
      )
    }
  }

  private sendActivity(now: number) {
    if (!this.metering || this.meterClients.size === 0) return

    this.activityLastSent = now
    const payload = JSON.stringify({
      type: 'activity',
      nodes: Object.fromEntries(
        [...this.activity].map(([id, lastActive]) => [id, now - lastActive]),
      ),
    } satisfies ServerMessage)

    for (const client of this.meterClients) {
      if (client.readyState === 1) client.send(payload)
    }
  }

  private sendMeterFrame() {
    if (!this.metering || this.meterClients.size === 0) return

    this.meterLastSent = Date.now()
    const payload = JSON.stringify({
      type: 'meter',
      frame: meterSnapshot(this.meterState, this.meterLastSent),
    } satisfies ServerMessage)

    for (const client of this.meterClients) {
      if (client.readyState === 1) client.send(payload)
    }
  }

  private stopMonitoring() {
    if (this.changeTimer) {
      clearTimeout(this.changeTimer)
      this.changeTimer = null
    }
    this.metering = false
    this.x32?.stopMeters()
    if (this.meterFlush) {
      clearTimeout(this.meterFlush)
      this.meterFlush = null
    }
    this.activity.clear()
    this.activityLastSent = 0
    this.raw = null
    this.liveConsole = null
    this.liveWarnings = []
    this.relevant.clear()
  }

  setMainView(mode: MainViewMode) {
    if (mode !== 'auto' && mode !== 'lcr' && mode !== 'lrm') return
    this.mainView = mode
    if (!this.snapshot) return

    this.graph = buildGraph(this.snapshot, this.graphWarnings, {
      mainView: mode,
    })
    this.broadcast({ type: 'snapshot', graph: this.graph })
  }

  private applySnapshot(snapshot: Snapshot, warnings: string[]) {
    this.snapshot = snapshot
    this.graphWarnings = warnings
    this.graph = buildGraph(snapshot, warnings, {
      mainView: this.mainView,
    })
    this.broadcast({ type: 'snapshot', graph: this.graph })
  }

  private setStatus(status: BridgeStatus) {
    this.status = status
    this.broadcast({ type: 'status', status })
  }

  private broadcast(message: ServerMessage) {
    const payload = JSON.stringify(message)
    for (const client of this.clients) {
      if (client.readyState === 1) client.send(payload)
    }
  }

  private send(ws: ClientSocket, message: ServerMessage) {
    if (ws.readyState === 1) ws.send(JSON.stringify(message))
  }

  getGraph(): FlowGraph | null {
    return this.graph
  }

  getSnapshot(): Snapshot | null {
    return this.snapshot
  }

  getStatus(): BridgeStatus {
    return this.status
  }

  shutdown() {
    this.generation += 1
    this.stopMonitoring()
    this.x32?.close()
    for (const client of this.clients) client.close()
  }
}

export const bridge = new Bridge()

async function handleImport(req: Request, url: URL): Promise<Response> {
  try {
    const declared = Number(req.headers.get('content-length') ?? '0')
    if (declared > IMPORT_LIMIT) {
      throw new Error('File is larger than the 25 MB limit')
    }

    const body = new Uint8Array(await req.arrayBuffer())
    if (body.length === 0) throw new Error('The uploaded file is empty')
    if (body.length > IMPORT_LIMIT) {
      throw new Error('File is larger than the 25 MB limit')
    }

    const fileName = url.searchParams.get('name') ?? 'scene.scn'
    let text: string
    let selectedName = fileName

    if (isZip(body)) {
      const scenes = scenesInZip(body)
      if (scenes.length === 0) {
        throw new Error('The archive does not contain any .scn scene files')
      }

      const wanted = url.searchParams.get('scene')
      const entry = wanted
        ? scenes.find(
            (scene) =>
              scene.path === wanted ||
              path.basename(scene.path) === wanted,
          )
        : scenes.length === 1
          ? scenes[0]
          : undefined

      if (!entry) {
        return Response.json({
          ok: true,
          needsScene: true,
          name: fileName,
          scenes: scenes.map((scene) => scene.path),
        })
      }

      text = entry.text
      selectedName = entry.path
    } else {
      text = new TextDecoder().decode(body)
    }

    if (!text.includes('/ch/') && !/^#\d/m.test(text)) {
      throw new Error('This does not look like an X32 scene file or backup')
    }

    const { sceneName, graph } = bridge.importScene(text, selectedName)
    return Response.json({
      ok: true,
      scene: sceneName,
      file: selectedName,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
    })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    )
  }
}

function sendJson(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

export async function handleFlowsRequest(
  req: Request,
): Promise<Response | null> {
  const url = new URL(req.url)

  if (url.pathname === '/health') {
    return sendJson({
      ok: true,
      status: bridge.getStatus(),
      hasGraph: Boolean(bridge.getGraph()),
    })
  }

  if (url.pathname === '/api/graph') {
    const graph = bridge.getGraph()
    if (!graph) return sendJson({ error: 'No snapshot yet' }, 404)
    return sendJson(graph)
  }

  if (url.pathname === '/api/snapshot') {
    const snapshot = bridge.getSnapshot()
    if (!snapshot) return sendJson({ error: 'No snapshot yet' }, 404)
    return sendJson(snapshot)
  }

  if (url.pathname === '/api/proxy') {
    return sendJson(await fetchProxyStatus())
  }

  if (url.pathname === '/api/scan') {
    try {
      return sendJson(await scanConsoles())
    } catch (error) {
      return sendJson(
        {
          error:
            error instanceof Error ? error.message : 'Network scan failed',
        },
        500,
      )
    }
  }

  if (url.pathname === '/api/import') {
    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 })
    }
    return handleImport(req, url)
  }

  if (url.pathname === '/api/graph.dot') {
    const graph = bridge.getGraph()
    if (!graph) return sendJson({ error: 'No snapshot yet' }, 404)

    let visible =
      url.searchParams.get('silent') === '1'
        ? graph
        : withoutSilentRoutes(graph)
    if (url.searchParams.get('muted') !== '1') {
      visible = withoutMutedRoutes(visible)
    }

    return new Response(
      graphToDot(visible, {
        values: url.searchParams.get('values') !== '0',
      }),
      {
        headers: {
          'content-type': 'text/vnd.graphviz',
          'content-disposition': 'attachment; filename="mixer-maestro.dot"',
        },
      },
    )
  }

  return null
}

export function attachFlowsClient(ws: ClientSocket): void {
  bridge.addClient(ws)
}

export function detachFlowsClient(ws: ClientSocket): void {
  bridge.removeClient(ws)
}

export function handleFlowsMessage(
  ws: ClientSocket,
  raw: string | Buffer | ArrayBuffer | Buffer[],
): void {
  const text =
    typeof raw === 'string'
      ? raw
      : Buffer.isBuffer(raw)
        ? raw.toString()
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString()
          : Buffer.from(raw).toString()
  let message: ClientMessage
  try {
    message = JSON.parse(text) as ClientMessage
  } catch {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON message' }))
    return
  }
  if (
    message.type === 'connect' ||
    message.type === 'refresh' ||
    message.type === 'disconnect' ||
    message.type === 'mainView' ||
    message.type === 'metering'
  ) {
    bridge.handleMessage(ws, message)
  }
}

export function shutdownFlowsBridge(): void {
  bridge.shutdown()
}

export function flowsHealth(): {
  ok: boolean
  state?: string
  message?: string
} {
  const status = bridge.getStatus()
  return {
    ok: true,
    state: status.state,
    message: status.message,
  }
}

let flowsServer: { stop(force?: boolean): void } | null = null

export async function startFlowsServer(): Promise<void> {
  const { default: index } = await import('../../index.html')
  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    development: process.env.NODE_ENV === 'development',
    routes: {
      '/': index,
      '/index.html': index,
    },
    async fetch(req: Request, server: { upgrade(req: Request): boolean }) {
      const url = new URL(req.url)

      if (url.pathname === '/ws') {
        if (server.upgrade(req)) return undefined
        return new Response('WebSocket upgrade failed', { status: 400 })
      }

      return (await handleFlowsRequest(req)) ?? new Response('Not found', { status: 404 })
    },
    websocket: {
      open(ws: ClientSocket) {
        attachFlowsClient(ws)
      },
      message(ws: ClientSocket, raw: string | Buffer) {
        handleFlowsMessage(ws, raw)
      },
      close(ws: ClientSocket) {
        detachFlowsClient(ws)
      },
    },
  })

  flowsServer = server
  console.log(`Mixer Maestro — Flows listening on http://${HOST}:${server.port}`)
  console.log(`  WebSocket: ws://localhost:${server.port}/ws`)
  console.log(
    `  Console:   ${
      DEFAULT_HOST
        ? `auto-connect ${DEFAULT_HOST}:${DEFAULT_X32_PORT}`
        : 'idle — connect, scan, or run Demo (set X32_HOST to auto-connect)'
    }`,
  )
}

if (import.meta.main) {
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  await startFlowsServer()
}

/**
 * Collect the parameter replay a switch sends after /xremote. The quiet
 * timeout lets the burst settle; the deadline prevents a chatty desk from
 * holding the connect open forever.
 */
function collectSnapshot(
  client: X32Client,
  addresses: Set<string>,
  quietMs: number,
  found = new Map<string, OscArgument[]>(),
): Promise<Map<string, OscArgument[]>> {
  return new Promise((resolve) => {
    let quiet: NodeJS.Timeout | null = null
    let settled = false

    const finish = () => {
      if (settled) return
      settled = true
      if (quiet) clearTimeout(quiet)
      clearTimeout(deadline)
      client.onParam = undefined
      resolve(found)
    }

    const deadline = setTimeout(finish, Math.max(1500, quietMs))
    const bump = () => {
      if (settled) return
      if (quiet) clearTimeout(quiet)
      quiet = setTimeout(finish, quietMs)
    }

    client.onParam = (address, args) => {
      if (!addresses.has(address)) return
      found.set(address, args)
      if (found.size >= addresses.size) {
        finish()
        return
      }
      bump()
    }

    bump()
  })
}

function sameArguments(
  previous: OscArgument[] | undefined,
  next: OscArgument[],
): boolean {
  if (!previous || previous.length !== next.length) return false
  return previous.every((value, index) => value === next[index])
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  bridge.shutdown()
  flowsServer?.stop(true)
  process.exit(0)
}

