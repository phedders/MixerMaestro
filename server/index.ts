import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'
import { buildGraph } from '../shared/graph.ts'
import { graphToDot } from '../shared/dot.ts'
import type {
  BridgeStatus,
  ClientMessage,
  ConsoleInfo,
  FlowGraph,
  ServerMessage,
  Snapshot,
} from '../shared/types.ts'
import { demoSnapshot } from './demo.ts'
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
  mode: 'demo' | 'live'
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
    message: 'Waiting for a console',
  }
  private generation = 0
  private busy = false
  private lastTarget: ConnectTarget = DEFAULT_HOST
    ? { mode: 'live', host: DEFAULT_HOST, port: DEFAULT_X32_PORT }
    : { mode: 'demo' }
  private autoStarted = false
  private progressAt = 0

  addClient(ws: WebSocket) {
    this.clients.add(ws)
    this.send(ws, { type: 'status', status: this.status })
    if (this.graph) this.send(ws, { type: 'snapshot', graph: this.graph })

    if (!this.graph && !this.busy && !this.autoStarted) {
      this.autoStarted = true
      void this.connect(this.lastTarget)
    }
  }

  removeClient(ws: WebSocket) {
    this.clients.delete(ws)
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
      void this.connect(this.lastTarget)
    }
  }

  private async connect(target: ConnectTarget) {
    const generation = ++this.generation
    this.busy = true
    const previous = this.x32
    this.x32 = null
    previous?.close()

    try {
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

      this.applySnapshot(snapshot, warnings)
      this.setStatus({
        state: 'ready',
        mode: 'live',
        host,
        message: `${identity.model} at ${host} — ${addresses.length - missing.length} parameters read`,
      })
    } catch (error) {
      if (generation !== this.generation) return
      const message = error instanceof Error ? error.message : String(error)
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

  private applySnapshot(snapshot: Snapshot, warnings: string[]) {
    this.snapshot = snapshot
    this.graph = buildGraph(snapshot, warnings)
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
      message.type === 'refresh'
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

  if (url.pathname === '/api/graph.dot') {
    const graph = bridge.getGraph()
    if (!graph) return sendJson(res, { error: 'No snapshot yet' }, 404)
    res.writeHead(200, {
      'content-type': MIME['.dot'],
      'content-disposition': 'attachment; filename="x32-flows.dot"',
    })
    return res.end(graphToDot(graph, { values: url.searchParams.get('values') !== '0' }))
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
    `  Console:   ${DEFAULT_HOST ? `${DEFAULT_HOST}:${DEFAULT_X32_PORT}` : 'demo mode (set X32_HOST for live)'}`,
  )
})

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
