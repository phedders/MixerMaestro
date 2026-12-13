import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer, type RawData } from 'ws'
import {
  canViewApp,
  isRole,
  permissionsForRole,
  type AppPermissions,
  type ClientPatch,
  type DeskMode,
  type OscRequest,
  type ParamArg,
  type ReconnectRequest,
} from '../../../packages/core/xremote.ts'
import { Auth, type AuthUser } from './auth.ts'
import { sessionInfo } from './main-api.ts'
import {
  loadConfig,
  saveDeskHistory,
  saveSurfaces,
  saveWled,
  type LogLevel,
  type XRemoteConfig,
} from './config.ts'
import { EMBEDDED_ASSETS } from './embedded-assets.generated.ts'
import { WebHub } from './hub.ts'
import { handleMainApi } from './main-api.ts'
import {
  BadRequestError,
  ConflictError,
  DeskOfflineError,
  PolicyError,
  XRemoteProxy,
  errorMessage,
} from './proxy.ts'
import { scanConsoles } from '../../../packages/core/x32/discover.ts'
import type { SurfaceAction } from '../../../packages/core/surfaces.ts'
import {
  attachFlowsClient,
  detachFlowsClient,
  flowsHealth,
  handleFlowsMessage,
  handleFlowsRequest,
  shutdownFlowsBridge,
  type ClientSocket,
} from '../../flows/server.ts'
import {
  startSurfaces,
  validateSurfacesConfig,
  type SurfacesRuntime,
} from './surfaces.ts'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(ROOT, '../../../dist')
const INDEX_FILE = path.join(DIST, 'main.html')
const API = '/proxy/api'
const WS_PATH = '/proxy/ws'
const WS_OSC_PATH = '/proxy/osc'
const PROTECTED_APP_PATHS = new Set([
  '/index.html',
  '/flows',
  '/flows/',
  '/mixer',
  '/mixer/',
  '/mixer.html',
  '/proxy',
  '/proxy/',
  '/proxy.html',
  '/surfaces',
  '/surfaces/',
  '/surfaces.html',
  '/xremote',
  '/xremote.html',
])

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.map': 'application/json',
}

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

let logLevel: LogLevel = 'info'

function log(level: LogLevel, message: string): void {
  if (LEVELS[level] < LEVELS[logLevel]) return
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`
  if (level === 'error' || level === 'warn') console.error(line)
  else console.log(line)
}

async function main(): Promise<void> {
  const loaded = loadConfig()
  const { config } = loaded
  logLevel = config.logLevel

  for (const warning of loaded.warnings) log('warn', warning)

  const auth = new Auth(
    config.users,
    config.sessionSecret,
    config.sessionTtlHours,
    config.serviceMaestroSecret,
  )
  let hub: WebHub | null = null
  const configPath =
    loaded.source === 'defaults'
      ? process.env.MIXER_MAESTRO_CONFIG ??
        process.env.XREMOTE_CONFIG ??
        'mixer-maestro.config.json'
      : loaded.source

  const proxy = new XRemoteProxy(
    config,
    auth,
    {
      onParam: (entry) => hub?.param(entry),
      onMeter: (frame) => hub?.meter(frame),
      onStatus: (status) => hub?.status(status),
      onClients: (clients, policy) => hub?.updateClients(clients, policy),
      onLog: (level, message) => log(level, message),
    },
    {
      onHistoryChange: (history) => {
        try {
          saveDeskHistory(configPath, history)
        } catch (error) {
          log('warn', `could not save desk history: ${errorMessage(error)}`)
        }
      },
    },
  )
  hub = new WebHub(proxy)
  runtime = { auth, proxy, config, configPath, flowsHealth }

  if (config.surfaces) {
    void startSurfaces(
      proxy,
      config.surfaces,
      log,
      (next) => {
        config.surfaces = next
        saveSurfaces(configPath, next)
      },
    )
      .then((handle) => {
        surfacesRuntime = handle
      })
      .catch((error) => log('warn', `surfaces: ${errorMessage(error)}`))
  }

  const wss = new WebSocketServer({ noServer: true })
  const upgradeUser = (req: IncomingMessage, url: URL): AuthUser | null => {
    const user = auth.userFromRequest(req)
    if (user) return user
    const token = url.searchParams.get('token')?.trim()
    if (!token) return null
    const assertion = auth.assertionFromToken(token)
    if (assertion) return assertion.user
    const result = auth.login(token, req.socket.remoteAddress ?? 'unknown')
    return result.ok ? result.user : null
  }
  const requestListener = (req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res).catch((error) => {
      const status = statusFor(error)
      if (status >= 500) log('error', `request failed: ${errorMessage(error)}`)
      if (!res.headersSent) {
        sendJson(res, { error: errorMessage(error) }, status)
      } else {
        res.end()
      }
    })
  }
  const server =
    config.tlsCertFile && config.tlsKeyFile
      ? createHttpsServer(
          {
            cert: readFileSync(config.tlsCertFile),
            key: readFileSync(config.tlsKeyFile),
          },
          requestListener,
        )
      : createServer(requestListener)

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/flows/ws') {
      const user = upgradeUser(req, url)
      const permissions = permissionsOf(user)
      if (!user || !permissions || !canViewApp(permissions, 'flows')) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const client = ws as unknown as ClientSocket
        attachFlowsClient(client)
        ws.on('message', (data) => handleFlowsMessage(client, data))
        ws.on('close', () => detachFlowsClient(client))
        ws.on('error', () => detachFlowsClient(client))
      })
      return
    }

    if (url.pathname === WS_OSC_PATH) {
      const user = upgradeUser(req, url)
      const permissions = permissionsOf(user)
      if (
        !user ||
        !permissions ||
        (!canViewApp(permissions, 'mixer') && !canViewApp(permissions, 'proxy'))
      ) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        const ip = req.socket.remoteAddress ?? 'unknown'
        const id = proxy.addWebOscClient(ws, user, ip)
        if (!id) {
          ws.close(1013, 'client limit reached')
          return
        }
        ws.on('message', (data, isBinary) => {
          if (isBinary) proxy.handleWebOscData(id, rawDataBytes(data))
        })
        ws.on('close', () => proxy.removeWebOscClient(id))
        ws.on('error', () => proxy.removeWebOscClient(id))
      })
      return
    }

    if (url.pathname !== WS_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }

    const user = upgradeUser(req, url)
    const permissions = permissionsOf(user)
    if (!user || !permissions || !canViewApp(permissions, 'mixer')) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const ip = req.socket.remoteAddress ?? 'unknown'
      hub?.add(ws, user, ip)
      ws.on('close', () => hub?.remove(ws))
      ws.on('error', () => hub?.remove(ws))
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.webPort, config.webHost, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  const boundPort =
    address && typeof address === 'object' ? address.port : config.webPort

  console.log('')
  console.log('  Mixer Maestro — Proxy')
  console.log(
    `  Web     ${config.tlsCertFile && config.tlsKeyFile ? 'https' : 'http'}://${displayHost(config.webHost)}:${boundPort}/`,
  )
  console.log(`  OSC     udp://${displayHost(config.oscHost)}:${config.oscPort}`)
  console.log(
    `  Desk    ${
      config.deskMode === 'demo'
        ? 'demo mode'
        : `${config.deskHost}:${config.deskPort}`
    }`,
  )
  console.log(`  Roles   viewer → operator → admin`)
  if (loaded.generatedAdminToken) {
    console.log('')
    console.log(`  Admin token: ${loaded.generatedAdminToken}`)
    console.log('  (save it now; it is not written to disk)')
  }
  console.log('')

  // Bind the UDP listener and start talking to the desk. HTTP is already up so
  // the login page can show connection progress while the handshake runs.
  void proxy.start().catch((error) => {
    log('error', errorMessage(error))
    console.error(
      '\nCould not start the OSC proxy. Is another process using UDP ' +
        `${config.oscPort}? Set "oscPort" to a free port in mixer-maestro.config.json.\n`,
    )
    shutdown(1)
  })

  let shuttingDown = false
  function shutdown(code = 0): void {
    if (shuttingDown) return
    shuttingDown = true
    log('info', 'shutting down')
    hub?.close()
    surfacesRuntime?.stop()
    shutdownFlowsBridge()
    wss.close()
    proxy.stop()
    server.close(() => process.exit(code))
    setTimeout(() => process.exit(code), 1500).unref()
  }

  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
}

/**
 * Same-origin framing must stay allowed even when external ancestors are
 * configured: the Mixer embeds Flows in an iframe, and the browser checks
 * every ancestor in the chain, not only the top-level page.
 */
export function frameAncestorsPolicy(configured: string[]): string {
  return [...new Set(["'self'", ...configured])].join(' ')
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const pathname = url.pathname

  res.setHeader('x-content-type-options', 'nosniff')
  // The handler needs the auth/proxy instances. They are stored on the module
  // scope after startup to keep the request function testable and small.
  const runtime = getRuntime()
  const frameAncestors = runtime?.config.frameAncestors ?? []
  if (!frameAncestors.length) {
    res.setHeader('x-frame-options', 'SAMEORIGIN')
  }
  res.setHeader(
    'content-security-policy',
    `frame-ancestors ${frameAncestorsPolicy(frameAncestors)}`,
  )
  res.setHeader('referrer-policy', 'no-referrer')
  if (!runtime) {
    return sendJson(res, { error: 'server is still starting' }, 503)
  }
  const { auth, proxy, config, configPath } = runtime

  if (pathname.startsWith('/main/api/')) {
    const gateUser = auth.userFromRequest(req)
    const gatePermissions = permissionsOf(gateUser)
    if (!gateUser) return sendJson(res, { error: 'not signed in' }, 401)
    if (!gatePermissions || !canViewApp(gatePermissions, 'main')) {
      return sendJson(res, { error: 'main access not granted' }, 403)
    }
    await handleMainApi(req, res, url, {
      auth,
      proxy,
      config,
      configPath,
      flowsHealth,
    })
    return
  }

  if (pathname === '/flows/health') {
    const user = auth.userFromRequest(req)
    if (!user) return sendJson(res, { error: 'not signed in' }, 401)
    return sendJson(res, flowsHealth())
  }

  if (pathname === '/flows/api' || pathname.startsWith('/flows/api/')) {
    const user = auth.userFromRequest(req)
    const permissions = permissionsOf(user)
    if (!user) return sendJson(res, { error: 'not signed in' }, 401)
    if (!permissions || !canViewApp(permissions, 'flows')) {
      return sendJson(res, { error: 'flows access not granted' }, 403)
    }
    const target = new URL(
      `${pathname.slice('/flows'.length)}${url.search}`,
      'http://localhost',
    )
    const response = await handleFlowsRequest(await toWebRequest(req, target))
    if (!response) {
      res.writeHead(404)
      res.end()
      return
    }
    await sendWebResponse(res, response)
    return
  }

  if (pathname === `${API}/health` || pathname === '/xremote/health') {
    const status = proxy.status()
    return sendJson(res, {
      ok: true,
      state: status.state,
      mode: status.mode,
      params: status.params,
      udpClients: status.udpClients,
      webClients: status.webClients,
    })
  }

  if (pathname === `${API}/session/assertion`) {
    if (req.method !== 'POST') {
      res.writeHead(405)
      res.end()
      return
    }
    const body = await readJson(req)
    const header = req.headers['x-mixer-maestro-assertion']
    const headerToken = Array.isArray(header) ? header[0] : header
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : ''
    const token =
      (isRecord(body) && typeof body.token === 'string' ? body.token.trim() : '') ||
      headerToken?.trim() ||
      bearer
    const assertion = auth.assertionFromToken(token)
    if (!assertion) {
      return sendJson(res, { error: 'invalid assertion' }, 401)
    }
    const remainingSeconds = Math.max(
      1,
      Math.floor((assertion.expiresAt - Date.now()) / 1000),
    )
    const maxAge = Math.min(auth.sessionTtlSeconds(), remainingSeconds)
    const session = auth.issue(assertion.user, maxAge * 1000)
    res.setHeader(
      'set-cookie',
      auth.cookieFor(session, auth.isSecureRequest(req), maxAge),
    )
    return sendJson(res, {
      ...sessionInfo(assertion.user),
      expiresAt: new Date(assertion.expiresAt).toISOString(),
    })
  }

  if (pathname === `${API}/session`) {
    if (req.method === 'POST') {
      const body = await readJson(req)
      const token =
        isRecord(body) && typeof body.token === 'string' ? body.token : ''
      const ip = req.socket.remoteAddress ?? 'unknown'
      const result = auth.login(token, ip)
      if (!result.ok) {
        if (result.error === 'rate') {
          return sendJson(
            res,
            { error: 'too many failed logins; wait five minutes and try again' },
            429,
          )
        }
        return sendJson(res, { error: 'invalid token' }, 401)
      }
      const session = auth.issue(result.user)
      res.setHeader(
        'set-cookie',
        auth.cookieFor(session, auth.isSecureRequest(req)),
      )
      return sendJson(res, {
        user: result.user.name,
        role: result.user.role,
      })
    }

    if (req.method === 'DELETE') {
      res.setHeader('set-cookie', auth.clearCookie())
      return sendJson(res, { ok: true })
    }

    if (req.method === 'GET') {
      const user = auth.userFromRequest(req)
      if (!user) return sendJson(res, { error: 'not signed in' }, 401)
      return sendJson(res, { user: user.name, role: user.role })
    }

    res.writeHead(405)
    res.end()
    return
  }

  if (pathname.startsWith(`${API}/`)) {
    const user = auth.userFromRequest(req)
    if (!user) return sendJson(res, { error: 'not signed in' }, 401)
    const apiPermissions = permissionsOf(user)
    if (
      !apiPermissions ||
      (!canViewApp(apiPermissions, 'mixer') &&
        !canViewApp(apiPermissions, 'proxy') &&
        !canViewApp(apiPermissions, 'surfaces'))
    ) {
      return sendJson(res, { error: 'mixer, proxy or surfaces access not granted' }, 403)
    }

    if (pathname === `${API}/status`) {
      if (req.method !== 'GET') return methodNotAllowed(res)
      return sendJson(res, {
        status: proxy.status(),
        session: { user: user.name, role: user.role },
      })
    }

    if (pathname === `${API}/params`) {
      if (req.method !== 'GET') return methodNotAllowed(res)
      const prefix = url.searchParams.get('prefix') ?? ''
      if (prefix && !prefix.startsWith('/')) {
        return sendJson(res, { error: 'prefix must start with /' }, 400)
      }
      return sendJson(res, { params: proxy.storeEntries(prefix) })
    }

    if (pathname === `${API}/osc`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      const body = await readJson(req)
      const request = parseOscRequest(body)
      try {
        const entry = await proxy.execute(
          user.role,
          request.address,
          request.args ?? [],
          request.query ?? false,
          request.timeoutMs,
        )
        return sendJson(res, entry ? { ok: true, entry } : { ok: true })
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, statusFor(error))
      }
    }

    if (pathname === `${API}/refresh`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'proxy', res)) return
      const result = proxy.refresh()
      return sendJson(res, result, result.started ? 202 : 409)
    }

    if (pathname === `${API}/clients`) {
      if (!requireAppAdmin(user, 'proxy', res)) return
      if (req.method === 'GET') {
        return sendJson(res, {
          clients: proxy.clientsInfo(),
          policy: proxy.policyInfo(),
        })
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req)
        const patch = parseClientPatch(body)
        try {
          const client = proxy.setClientRole(patch.id, patch.role)
          return sendJson(res, { ok: true, client })
        } catch (error) {
          return sendJson(res, { error: errorMessage(error) }, statusFor(error))
        }
      }
      if (req.method === 'DELETE') {
        const id = url.searchParams.get('id')
        if (!id) return sendJson(res, { error: 'id is required' }, 400)
        proxy.forgetClient(id)
        return sendJson(res, { ok: true })
      }
      return methodNotAllowed(res)
    }

    if (pathname === `${API}/desks`) {
      if (!requireAppAdmin(user, 'proxy', res)) return
      if (req.method === 'GET') {
        const status = proxy.status()
        return sendJson(res, {
          desks: proxy.deskHistoryEntries(),
          active: {
            mode: status.mode,
            host: status.host,
            port: status.port,
            state: status.state,
            retry: status.retry,
          },
        })
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req)
        if (!isRecord(body) || typeof body.host !== 'string') {
          return sendJson(res, { error: 'host is required' }, 400)
        }
        const port = typeof body.port === 'number' ? body.port : 10023
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return sendJson(res, { error: 'invalid port' }, 400)
        }
        try {
          const entry = proxy.setDeskAutoConnect(
            body.host.trim(),
            port,
            body.autoConnect === true,
          )
          return sendJson(res, { ok: true, desk: entry })
        } catch (error) {
          return sendJson(res, { error: errorMessage(error) }, statusFor(error))
        }
      }
      if (req.method === 'DELETE') {
        const host = url.searchParams.get('host')?.trim()
        const port = Number(url.searchParams.get('port') ?? 10023)
        if (!host) return sendJson(res, { error: 'host is required' }, 400)
        if (!proxy.removeDeskHistory(host, port)) {
          return sendJson(res, { error: 'no such desk' }, 404)
        }
        return sendJson(res, { ok: true })
      }
      return methodNotAllowed(res)
    }

    if (pathname === `${API}/wled`) {
      if (!requireAppAdmin(user, 'proxy', res)) return
      if (req.method === 'GET') {
        return sendJson(res, {
          config: proxy.wledConfig(),
          status: proxy.wledStatus(),
        })
      }
      if (req.method === 'PUT') {
        const body = await readJson(req)
        try {
          const config = proxy.setWledConfig(body)
          saveWled(configPath, config)
          return sendJson(res, {
            config,
            status: proxy.wledStatus(),
          })
        } catch (error) {
          return sendJson(
            res,
            { error: errorMessage(error) },
            statusFor(error),
          )
        }
      }
      return methodNotAllowed(res)
    }

    if (pathname === `${API}/wled/test`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'proxy', res)) return
      try {
        proxy.testWled()
        return sendJson(res, { ok: true })
      } catch (error) {
        return sendJson(
          res,
          { error: errorMessage(error) },
          statusFor(error),
        )
      }
    }

    if (pathname === `${API}/surfaces`) {
      if (req.method !== 'GET') return methodNotAllowed(res)
      if (!surfacesRuntime) {
        return sendJson(res, { configured: false, units: [] })
      }
      return sendJson(res, {
        configured: true,
        ...surfacesRuntime.status(),
      })
    }

    if (pathname === `${API}/surfaces/config`) {
      if (!requireAppAdmin(user, 'surfaces', res)) return
      if (req.method === 'GET') {
        return sendJson(res, { surfaces: config.surfaces ?? null })
      }
      if (req.method !== 'PUT' && req.method !== 'POST') {
        return methodNotAllowed(res)
      }
      if (!requireAppAdmin(user, 'surfaces', res)) return

      const body = await readJson(req)
      const value =
        isRecord(body) && 'surfaces' in body ? body.surfaces : body
      if (value !== null && !isRecord(value)) {
        return sendJson(res, { error: 'surfaces must be an object or null' }, 400)
      }

      if (value === null) {
        surfacesRuntime?.stop()
        surfacesRuntime = null
        config.surfaces = undefined
        try {
          saveSurfaces(configPath, undefined)
        } catch (error) {
          return sendJson(res, { error: errorMessage(error) }, 500)
        }
        return sendJson(res, { ok: true, configured: false })
      }

      const system = value as unknown as typeof config.surfaces
      if (!system) {
        return sendJson(res, { error: 'surfaces must be an object or null' }, 400)
      }
      try {
        validateSurfacesConfig(system)
        saveSurfaces(configPath, system)
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, 400)
      }

      surfacesRuntime?.stop()
      surfacesRuntime = null
      config.surfaces = system
      try {
        surfacesRuntime = await startSurfaces(proxy, system, log, (next) => {
          config.surfaces = next
          saveSurfaces(configPath, next)
        })
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, 500)
      }
      return sendJson(res, {
        ok: true,
        configured: true,
        ...surfacesRuntime.status(),
      })
    }

    if (pathname === `${API}/surfaces/learn`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'surfaces', res)) return
      if (!surfacesRuntime) {
        return sendJson(res, { error: 'surface runtime is not configured' }, 409)
      }
      const body = await readJson(req)
      if (!isRecord(body) || typeof body.unitId !== 'string') {
        return sendJson(res, { error: 'unitId is required' }, 400)
      }
      if (!isRecord(body.action) || typeof body.action.action !== 'string') {
        return sendJson(res, { error: 'action must be a surface action object' }, 400)
      }
      try {
        const binding = await surfacesRuntime.learn(
          body.unitId,
          body.action as unknown as SurfaceAction,
        )
        return sendJson(res, {
          ok: true,
          ...binding,
          surfaces: config.surfaces ?? null,
        })
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, 408)
      }
    }

    if (pathname === `${API}/surfaces/mode`) {
      if (req.method !== 'POST' && req.method !== 'PUT') {
        return methodNotAllowed(res)
      }
      if (!requireAppAdmin(user, 'surfaces', res)) return
      if (!surfacesRuntime) {
        return sendJson(res, { error: 'surface runtime is not configured' }, 409)
      }
      const body = await readJson(req)
      const modeId =
        isRecord(body) && typeof body.modeId === 'string'
          ? body.modeId.trim()
          : ''
      if (!modeId) return sendJson(res, { error: 'modeId is required' }, 400)
      try {
        const status = surfacesRuntime.setMode(modeId)
        if (config.surfaces) {
          config.surfaces.defaultMode = modeId
          saveSurfaces(configPath, config.surfaces)
        }
        return sendJson(res, { ok: true, ...status })
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, 400)
      }
    }

    if (pathname === `${API}/policy`) {
      if (req.method !== 'GET') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'proxy', res)) return
      return sendJson(res, proxy.policyInfo())
    }

    if (pathname === `${API}/reconnect`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'proxy', res)) return
      const body = await readJson(req)
      const request = parseReconnect(body)
      try {
        const status = await proxy.reconnect(
          request.mode,
          request.host,
          request.port,
        )
        return sendJson(res, { ok: true, status })
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, statusFor(error))
      }
    }

    if (pathname === `${API}/scan`) {
      if (req.method !== 'POST') return methodNotAllowed(res)
      if (!requireAppAdmin(user, 'proxy', res)) return
      try {
        const result = await scanConsoles({ timeoutMs: 2500 })
        return sendJson(res, result)
      } catch (error) {
        return sendJson(res, { error: errorMessage(error) }, 500)
      }
    }

    return sendJson(res, { error: 'not found' }, 404)
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return methodNotAllowed(res)
  }

  if (PROTECTED_APP_PATHS.has(pathname)) {
    const appUser = auth.userFromRequest(req)
    const permissions = permissionsOf(appUser)
    if (!appUser || !permissions) {
      res.writeHead(302, { location: '/' })
      res.end()
      return
    }
    const appForPath =
      pathname.startsWith('/flows')
        ? 'flows'
        : pathname.startsWith('/mixer')
          ? 'mixer'
          : pathname.startsWith('/surfaces')
            ? 'surfaces'
            : pathname.startsWith('/proxy') || pathname.startsWith('/xremote')
              ? 'proxy'
              : 'main'
    const required =
      appForPath === 'proxy' ? 'admin' : 'view'
    const grant = permissions[appForPath]
    if (
      grant === 'none' ||
      (required === 'admin' && grant !== 'admin')
    ) {
      res.writeHead(302, { location: '/' })
      res.end()
      return
    }
  }

  serveStatic(pathname, req, res)
}

interface Runtime {
  auth: Auth
  proxy: XRemoteProxy
  config: XRemoteConfig
  configPath: string
  flowsHealth: () => { ok: boolean; state?: string; message?: string }
}

let runtime: Runtime | null = null
let surfacesRuntime: SurfacesRuntime | null = null

function getRuntime(): Runtime | null {
  return runtime
}

function permissionsOf(user: AuthUser | null): AppPermissions | null {
  return user ? user.permissions ?? permissionsForRole(user.role) : null
}

function requireAppAdmin(
  user: AuthUser,
  app: 'main' | 'flows' | 'mixer' | 'proxy' | 'surfaces',
  res: ServerResponse,
): boolean {
  const permissions = permissionsOf(user)
  if (permissions?.[app] === 'admin') return true
  sendJson(res, { error: `${app} admin grant required` }, 403)
  return false
}

function methodNotAllowed(res: ServerResponse): void {
  res.writeHead(405)
  res.end()
}

function statusFor(error: unknown): number {
  if (
    error instanceof PolicyError ||
    error instanceof BadRequestError ||
    error instanceof ConflictError ||
    error instanceof DeskOfflineError
  ) {
    return error.status
  }
  return 500
}

function parseOscRequest(body: unknown): OscRequest {
  if (!isRecord(body)) throw new BadRequestError('expected a JSON object')
  const address = typeof body.address === 'string' ? body.address.trim() : ''
  if (!address.startsWith('/')) {
    throw new BadRequestError('address must start with /')
  }
  if (address.length > 300) throw new BadRequestError('address is too long')

  const args: ParamArg[] = []
  if (body.args !== undefined) {
    if (!Array.isArray(body.args) || body.args.length > 16) {
      throw new BadRequestError('args must be an array of at most 16 values')
    }
    for (const [index, arg] of body.args.entries()) {
      if (!isRecord(arg)) {
        throw new BadRequestError(`args[${index}] must be an object`)
      }
      const type = arg.type
      if (type !== 'i' && type !== 'f' && type !== 's') {
        throw new BadRequestError(`args[${index}].type must be i, f or s`)
      }
      if (typeof arg.value !== 'number' && typeof arg.value !== 'string') {
        throw new BadRequestError(`args[${index}].value must be a number or string`)
      }
      args.push({ type, value: arg.value })
    }
  }

  let timeoutMs: number | undefined
  if (body.timeoutMs !== undefined) {
    if (
      typeof body.timeoutMs !== 'number' ||
      !Number.isFinite(body.timeoutMs) ||
      body.timeoutMs < 100 ||
      body.timeoutMs > 10_000
    ) {
      throw new BadRequestError('timeoutMs must be between 100 and 10000')
    }
    timeoutMs = body.timeoutMs
  }

  return {
    address,
    args,
    query: body.query === true,
    timeoutMs,
  }
}

function parseClientPatch(body: unknown): ClientPatch {
  if (!isRecord(body)) throw new BadRequestError('expected a JSON object')
  if (typeof body.id !== 'string' || !body.id) {
    throw new BadRequestError('id is required')
  }
  if (body.role === null) return { id: body.id, role: null }
  if (!isRole(body.role)) {
    throw new BadRequestError('role must be viewer, operator, admin or null')
  }
  return { id: body.id, role: body.role }
}

function parseReconnect(body: unknown): ReconnectRequest {
  if (!isRecord(body)) throw new BadRequestError('expected a JSON object')
  const mode: DeskMode = body.mode === 'demo' ? 'demo' : 'live'
  const host = typeof body.host === 'string' ? body.host.trim() : undefined
  const port = typeof body.port === 'number' ? body.port : undefined
  if (mode === 'live' && !host) {
    throw new BadRequestError('host is required for a live desk')
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new BadRequestError('port must be between 1 and 65535')
  }
  return { mode, host, port }
}

function serveStatic(
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    res.writeHead(400)
    res.end('Bad request')
    return
  }

  if (
    decoded === '/' ||
    decoded === '/main' ||
    decoded === '/main/' ||
    decoded === '/main.html'
  ) {
    decoded = '/main.html'
  } else if (decoded === '/proxy' || decoded === '/proxy/') {
    decoded = '/proxy.html'
  } else if (decoded === '/mixer' || decoded === '/mixer/') {
    decoded = '/mixer.html'
  } else if (decoded === '/xremote' || decoded === '/xremote.html') {
    decoded = '/mixer.html'
  } else if (decoded === '/flows' || decoded === '/flows/') {
    decoded = '/index.html'
  } else if (decoded === '/surfaces' || decoded === '/surfaces/') {
    decoded = '/surfaces.html'
  }

  // A compiled binary has no dist/ directory: serve the embedded copy first.
  const embedded =
    EMBEDDED_ASSETS[decoded] ??
    (path.extname(decoded) === '' ? EMBEDDED_ASSETS['/main.html'] : undefined)
  if (embedded) {
    const body = Buffer.from(embedded.base64, 'base64')
    res.writeHead(200, {
      'content-type': embedded.type,
      'content-length': body.length,
      'cache-control': embedded.type.includes('text/html')
        ? 'no-cache'
        : 'public, max-age=3600',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    res.end(body)
    return
  }

  if (!existsSync(INDEX_FILE)) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(
      'Mixer Maestro Proxy is running. Start the UI with "npm run dev:mixer", or run "npm run build" and restart to serve it from here.',
    )
    return
  }

  const safePath = path.normalize(path.join(DIST, decoded))
  if (safePath !== DIST && !safePath.startsWith(`${DIST}${path.sep}`)) {
    res.writeHead(400)
    res.end('Bad request')
    return
  }

  if (existsSync(safePath) && !statSync(safePath).isDirectory()) {
    const extension = path.extname(safePath)
    res.writeHead(200, {
      'content-type': MIME[extension] ?? 'application/octet-stream',
      'cache-control':
        extension === '.html' ? 'no-cache' : 'public, max-age=3600',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(safePath).pipe(res)
    return
  }

  if (path.extname(decoded) !== '') {
    res.writeHead(404)
    res.end('Not found')
    return
  }

  res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStream(INDEX_FILE).pipe(res)
}

async function toWebRequest(
  req: IncomingMessage,
  url: URL,
): Promise<Request> {
  const headers = { ...req.headers }
  delete headers.host
  delete headers.connection
  delete headers['content-length']
  delete headers['transfer-encoding']
  const init: RequestInit = {
    method: req.method,
    headers: headers as unknown as RequestInit['headers'],
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = await readBodyBuffer(req, 30 * 1024 * 1024)
  }
  return new Request(url.toString(), init)
}

async function sendWebResponse(
  res: ServerResponse,
  response: Response,
): Promise<void> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    headers[name] = value
  })
  const body = Buffer.from(await response.arrayBuffer())
  headers['content-length'] = String(body.length)
  res.writeHead(response.status, headers)
  res.end(body)
}

async function readBodyBuffer(
  req: IncomingMessage,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('request body is too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson(
  req: IncomingMessage,
  limit = 128 * 1024,
): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new BadRequestError('request body is too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new BadRequestError('invalid JSON body')
  }
}

function sendJson(res: ServerResponse, body: unknown, status = 200): void {
  if (res.headersSent) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function rawDataBytes(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) return new Uint8Array(data)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data))
  return new Uint8Array(data)
}

function displayHost(host: string): string {
  if (!host || host === '0.0.0.0' || host === '::') return 'localhost'
  return host
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Keep the runtime available to the request handler. main() assigns it after
// constructing the proxy and auth instance.
runtime = null

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(errorMessage(error))
    process.exit(1)
  })
}

export { main, parseOscRequest, parseClientPatch, parseReconnect }
