import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'
import {
  buildGraph,
  withoutMutedRoutes,
  withoutSilentRoutes,
} from '../shared/graph.ts'
import { graphToDot } from '../shared/dot.ts'
import type {
  BridgeStatus,
  ClientMessage,
  ConsoleInfo,
  ConsoleMode,
  FlowGraph,
  MainViewMode,
  ServerMessage,
  Snapshot,
} from '../shared/types.ts'
import { demoSnapshot } from './demo.ts'
import { scanConsoles } from './x32/discover.ts'
import type { OscArgument } from '../shared/osc.ts'
import {
  applyMeterPacket,
  createMeterState,
  meterSnapshot,
} from './x32/meters.ts'
import { updateActivity } from './x32/activity.ts'
import { isZip, parseScene, scenesInZip } from './x32/scene.ts'
import { X32Client } from './x32/client.ts'
import { parseSnapshot } from './x32/parse.ts'
import { planAddresses } from './x32/plan.ts'

const PORT = Number(process.env.BRIDGE_PORT ?? 8090)
const DEFAULT_HOST = process.env.X32_HOST
const DEFAULT_X32_PORT = Number(process.env.X32_PORT ?? 10023)
const ROOT = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(ROOT, '../dist')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.dot': 'text/vnd.graphviz',
}

interface ConnectTarget {
  mode: ConsoleMode
  host?: string
  port?: number
}

class Bridge {
  private clients = new Set<WebSocket>()
  private x32: X32Client | null = null
  private snapshot: Snapshot | null = null
  private graph: FlowGraph | null = null
  private status: BridgeStatus = {
    state: 'idle',
    mode: DEFAULT_HOST ? 'live' : 'demo',
    message: DEFAULT_HOST
      ? 'Connecting to the configured console…'
      : 'No console loaded — run Demo, scan, or connect',
  }
  private generation = 0
  private busy = false
  private lastTarget: ConnectTarget = DEFAULT_HOST
    ? { mode: 'live', host: DEFAULT_HOST, port: DEFAULT_X32_PORT }
    : { mode: 'demo' }
  private lastFile: { name: string; text: string; sceneName: string } | null = null
  private autoStarted = false
  private progressAt = 0
  private raw: Map<string, OscArgument[]> | null = null
  private liveConsole: ConsoleInfo | null = null
  private liveWarnings: string[] = []
  private relevant = new Set<string>()
  private changeTimer: NodeJS.Timeout | null = null
  private meterClients = new Set<WebSocket>()
  private meterState = createMeterState()
  private meterLastSent = 0
  private meterFlush: NodeJS.Timeout | null = null
  private activity = new Map<string, number>()
  private activityLastSent = 0
  private metering = false
  private graphWarnings: string[] = []
  private mainView: MainViewMode = 'auto'

  addClient(ws: WebSocket) {
    this.clients.add(ws)
    this.send(ws, { type: 'status', status: this.status })
    if (this.graph) this.send(ws, { type: 'snapshot', graph: this.graph })

    if (!this.graph && !this.busy && !this.autoStarted && DEFAULT_HOST) {
      this.autoStarted = true
      void this.connect({
        mode: 'live',
        host: DEFAULT_HOST,
        port: DEFAULT_X32_PORT,
      })
    }
  }

  removeClient(ws: WebSocket) {
    this.clients.delete(ws)
    this.meterClients.delete(ws)
    this.syncMetering()
  }

  handleMessage(ws: WebSocket, message: ClientMessage) {
    if (message.type === 'connect') {
      if (message.mode === 'demo') {
        this.lastTarget = { mode: 'demo' }
        void this.connect(this.lastTarget)
      } else {
        const host = message.host.trim()
        if (!host) {
          this.send(ws, { type: 'error', message: 'Enter the console IP address or hostname.' })
          return
        }
        const port = message.port ?? DEFAULT_X32_PORT
        this.lastTarget = { mode: 'live', host, port }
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
    this.generation += 1
    this.busy = false
    this.stopMonitoring()
    this.x32?.close()
    this.x32 = null
    this.snapshot = null
    this.graph = null
    this.lastTarget = host
      ? { mode: 'live', host, port: DEFAULT_X32_PORT }
      : { mode: 'demo' }

    this.setStatus({
      state: 'idle',
      mode: 'live',
      host,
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
          message: 'Building demo console…',
        })
        await delay(180)
        if (generation !== this.generation) return

        const snapshot = demoSnapshot()
        this.applySnapshot(snapshot, [])
        this.setStatus({
          state: 'ready',
          mode: 'demo',
          message: 'Demo console — no hardware connected',
        })
        this.syncMetering()
        return
      }

      const host = target.host ?? ''
      const port = target.port ?? DEFAULT_X32_PORT
      const client = new X32Client(host, port)
      this.x32 = client

      this.setStatus({
        state: 'connecting',
        mode: 'live',
        host,
        message: `Connecting to ${host}:${port}…`,
      })

      const identity = await client.connect()
      if (generation !== this.generation) {
        client.close()
        return
      }

      this.setStatus({
        state: 'downloading',
        mode: 'live',
        host,
        message: 'Handshake complete — reading parameters…',
      })

      const addresses = planAddresses()
      const { raw, missing } = await client.download(addresses, (done, total) => {
        const now = Date.now()
        if (now - this.progressAt < 100 && done < total) return
        this.progressAt = now
        this.broadcast({ type: 'progress', done, total })
        this.setStatus({
          state: 'downloading',
          mode: 'live',
          host,
          message: `Reading parameters… ${done} / ${total}`,
        })
      })

      if (generation !== this.generation) {
        client.close()
        return
      }

      const consoleInfo: ConsoleInfo = {
        name: identity.name,
        model: identity.model,
        firmware: identity.firmware,
        host,
        port,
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
        message: `${identity.model} at ${host} — ${addresses.length - missing.length} parameters read · monitoring changes`,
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
      if (client.readyState === WebSocket.OPEN) client.send(payload)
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
      if (client.readyState === WebSocket.OPEN) client.send(payload)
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
      if (client.readyState === WebSocket.OPEN) client.send(payload)
    }
  }

  private send(ws: WebSocket, message: ServerMessage) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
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

const bridge = new Bridge()
const wss = new WebSocketServer({ noServer: true })

wss.on('connection', (ws) => {
  bridge.addClient(ws)

  ws.on('message', (data) => {
    let message: ClientMessage
    try {
      message = JSON.parse(String(data)) as ClientMessage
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
  })

  ws.on('close', () => bridge.removeClient(ws))
  ws.on('error', () => bridge.removeClient(ws))
})

function requestListener(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

  if (url.pathname === '/health') {
    return sendJson(res, {
      ok: true,
      status: bridge.getStatus(),
      hasGraph: Boolean(bridge.getGraph()),
    })
  }

  if (url.pathname === '/api/graph') {
    const graph = bridge.getGraph()
    if (!graph) return sendJson(res, { error: 'No snapshot yet' }, 404)
    return sendJson(res, graph)
  }

  if (url.pathname === '/api/snapshot') {
    const snapshot = bridge.getSnapshot()
    if (!snapshot) return sendJson(res, { error: 'No snapshot yet' }, 404)
    return sendJson(res, snapshot)
  }

  if (url.pathname === '/api/scan') {
    void scanConsoles()
      .then((result) => sendJson(res, result))
      .catch((error) =>
        sendJson(
          res,
          {
            error:
              error instanceof Error ? error.message : 'Network scan failed',
          },
          500,
        ),
      )
    return
  }

  if (url.pathname === '/api/import') {
    if (req.method !== 'POST') {
      res.writeHead(405)
      return res.end()
    }
    void handleImport(req, res, url)
    return
  }

  if (url.pathname === '/api/graph.dot') {
    const graph = bridge.getGraph()
    if (!graph) return sendJson(res, { error: 'No snapshot yet' }, 404)
    let visible =
      url.searchParams.get('silent') === '1'
        ? graph
        : withoutSilentRoutes(graph)
    if (url.searchParams.get('muted') !== '1') {
      visible = withoutMutedRoutes(visible)
    }
    res.writeHead(200, {
      'content-type': MIME['.dot'],
      'content-disposition': 'attachment; filename="x32-flows.dot"',
    })
    return res.end(
      graphToDot(visible, { values: url.searchParams.get('values') !== '0' }),
    )
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    return res.end()
  }

  serveStatic(url.pathname, res)
}

function serveStatic(pathname: string, res: ServerResponse) {
  if (!existsSync(DIST)) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end(
      'x32-flows bridge is running. Start the UI with "npm run dev", or run "npm run build" and restart to serve it from here.',
    )
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    res.writeHead(400)
    return res.end('Bad request')
  }

  const safePath = path.normalize(path.join(DIST, decoded))
  if (!safePath.startsWith(DIST) || !existsSync(safePath) || statSync(safePath).isDirectory()) {
    if (path.extname(pathname) !== '') {
      res.writeHead(404)
      return res.end('Not found')
    }
    const index = path.join(DIST, 'index.html')
    if (!existsSync(index)) {
      res.writeHead(404)
      return res.end('Not found')
    }
    res.writeHead(200, { 'content-type': MIME['.html'] })
    return createReadStream(index).pipe(res)
  }

  const extension = path.extname(safePath)
  res.writeHead(200, {
    'content-type': MIME[extension] ?? 'application/octet-stream',
  })
  return createReadStream(safePath).pipe(res)
}

async function handleImport(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) {
  try {
    const body = await readBody(req, 25 * 1024 * 1024)
    if (body.length === 0) throw new Error('The uploaded file is empty')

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
        return sendJson(res, {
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
    return sendJson(res, {
      ok: true,
      scene: sceneName,
      file: selectedName,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
    })
  } catch (error) {
    return sendJson(
      res,
      { error: error instanceof Error ? error.message : String(error) },
      400,
    )
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('File is larger than the 25 MB limit')
    chunks.push(buffer)
  }

  return new Uint8Array(Buffer.concat(chunks))
}

function sendJson(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = createServer(requestListener)

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  if (url.pathname !== '/ws') {
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req)
  })
})

server.listen(PORT, () => {
  console.log(`x32-flows bridge listening on http://localhost:${PORT}`)
  console.log(`  WebSocket: ws://localhost:${PORT}/ws`)
  console.log(
    `  Console:   ${
      DEFAULT_HOST
        ? `auto-connect ${DEFAULT_HOST}:${DEFAULT_X32_PORT}`
        : 'idle — connect, scan, or run Demo (set X32_HOST to auto-connect)'
    }`,
  )
})

function sameArguments(
  previous: OscArgument[] | undefined,
  next: OscArgument[],
): boolean {
  if (!previous || previous.length !== next.length) return false
  return previous.every((value, index) => {
    const other = next[index]
    if (value instanceof Uint8Array || other instanceof Uint8Array) {
      return value === other
    }
    return value === other
  })
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function shutdown() {
  bridge.shutdown()
  wss.close()
  server.close()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
