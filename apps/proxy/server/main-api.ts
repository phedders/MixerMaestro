import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  isRole,
  permissionsForRole,
  type Role,
} from '../../../packages/core/xremote.ts'
import type { Auth, AuthUser } from './auth.ts'
import { saveUsers, type XRemoteConfig, type UserConfig } from './config.ts'
import type { XRemoteProxy } from './proxy.ts'

export interface MainApiContext {
  auth: Auth
  proxy: XRemoteProxy
  config: XRemoteConfig
  configPath: string
  flowsUrl: string
}

interface OverviewApp {
  id: 'flows' | 'proxy' | 'mixer' | 'surfaces'
  name: string
  path: string
  description: string
  available: boolean
}

/**
 * `/main/api/*` — the main launcher, user management and settings.
 * All routes require a session; user/settings mutation requires admin.
 */
export async function handleMainApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: MainApiContext,
): Promise<void> {
  const user = ctx.auth.userFromRequest(req)
  if (!user) {
    sendJson(res, { error: 'not signed in' }, 401)
    return
  }

  const pathname = url.pathname

  if (pathname === '/main/api/overview') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    const [status, flows] = await Promise.all([
      Promise.resolve(ctx.proxy.status()),
      fetchFlowsHealth(ctx.flowsUrl),
    ])
    return sendJson(res, {
      session: sessionInfo(user),
      status,
      flows,
      stats: {
        params: status.params,
        udpClients: status.udpClients,
        webClients: status.webClients,
        users: ctx.auth.listUsers().length,
      },
      apps: overviewApps(user),
      auth: authSummary().auth,
    })
  }

  if (pathname === '/main/api/auth') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    return sendJson(res, {
      session: sessionInfo(user),
      ...authSummary(),
    })
  }

  if (pathname === '/main/api/users') {
    if (!admin(user, res)) return
    if (req.method === 'GET') {
      return sendJson(res, { users: ctx.auth.listUsers() })
    }
    if (req.method === 'POST') {
      const body = await readJson(req)
      if (!isRecord(body)) return badRequest(res, 'expected a JSON object')
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!validName(name)) return badRequest(res, 'invalid user name')
      if (!isRole(body.role)) return badRequest(res, 'invalid role')
      const snapshot = ctx.auth.usersForConfig()
      try {
        const created = ctx.auth.createUser(name, body.role)
        saveUsers(ctx.configPath, ctx.auth.usersForConfig())
        return sendJson(res, { ok: true, user: created.user, token: created.token }, 201)
      } catch (error) {
        ctx.auth.replaceUsers(snapshot)
        return sendJson(res, { error: errorMessage(error) }, 400)
      }
    }
    return methodNotAllowed(res)
  }

  if (pathname.startsWith('/main/api/users/')) {
    if (!admin(user, res)) return
    const name = decodeURIComponent(pathname.slice('/main/api/users/'.length))
    if (!name) return badRequest(res, 'user name is required')

    if (req.method === 'PATCH') {
      const body = await readJson(req)
      if (!isRecord(body)) return badRequest(res, 'expected a JSON object')
      const target = ctx.auth.findUser(name)
      if (!target) return sendJson(res, { error: 'no such user' }, 404)
      if (body.role !== undefined && !isRole(body.role)) {
        return badRequest(res, 'invalid role')
      }
      if (
        target.role === 'admin' &&
        body.role !== undefined &&
        body.role !== 'admin' &&
        ctx.auth.adminCount() <= 1
      ) {
        return badRequest(res, 'cannot remove the last admin')
      }
      const rotateToken = body.rotateToken === true
      const snapshot = ctx.auth.usersForConfig()
      try {
        const updated = ctx.auth.updateUser(name, {
          role: isRole(body.role) ? body.role : undefined,
          rotateToken,
        })
        if (!updated) return sendJson(res, { error: 'no such user' }, 404)
        saveUsers(ctx.configPath, ctx.auth.usersForConfig())
        return sendJson(res, { ok: true, ...updated })
      } catch (error) {
        ctx.auth.replaceUsers(snapshot)
        return sendJson(res, { error: errorMessage(error) }, 400)
      }
    }

    if (req.method === 'DELETE') {
      if (name === user.name) return badRequest(res, 'cannot delete your own account')
      const target = ctx.auth.findUser(name)
      if (!target) return sendJson(res, { error: 'no such user' }, 404)
      if (target.role === 'admin' && ctx.auth.adminCount() <= 1) {
        return badRequest(res, 'cannot delete the last admin')
      }
      const snapshot = ctx.auth.usersForConfig()
      ctx.auth.deleteUser(name)
      try {
        saveUsers(ctx.configPath, ctx.auth.usersForConfig())
        return sendJson(res, { ok: true })
      } catch (error) {
        ctx.auth.replaceUsers(snapshot)
        return sendJson(res, { error: errorMessage(error) }, 500)
      }
    }

    return methodNotAllowed(res)
  }

  if (pathname === '/main/api/settings') {
    if (!admin(user, res)) return
    if (req.method !== 'GET') return methodNotAllowed(res)
    return sendJson(res, settingsSummary(ctx.config, ctx.auth.listUsers().length))
  }

  return sendJson(res, { error: 'not found' }, 404)
}

export function sessionInfo(user: AuthUser): {
  user: string
  role: Role
  permissions: ReturnType<typeof permissionsForRole>
} {
  return {
    user: user.name,
    role: user.role,
    permissions: permissionsForRole(user.role),
  }
}

function overviewApps(user: AuthUser): OverviewApp[] {
  const permissions = permissionsForRole(user.role)
  const apps: OverviewApp[] = [
    {
      id: 'mixer',
      name: 'Mixer',
      path: '/mixer/',
      description: 'Channels, buses, DCAs, sends, routing, scenes and access.',
      available: permissions.mixer !== 'none',
    },
    {
      id: 'flows',
      name: 'Flows',
      path: '/flows/',
      description: 'Read-only signal-flow map, scene import and I/O naming.',
      available: permissions.flows !== 'none',
    },
    {
      id: 'proxy',
      name: 'Proxy',
      path: '/proxy/',
      description: 'Desk connection, UDP clients, policy and raw OSC.',
      available: permissions.proxy !== 'none',
    },
    {
      id: 'surfaces',
      name: 'Surfaces',
      path: '/surfaces/',
      description: 'X-TOUCH / EXTENDER banks, modes and bindings.',
      available: permissions.surfaces !== 'none',
    },
  ]
  return apps
}

function authSummary(): {
  auth: {
    passkeys: { enabled: boolean; message: string }
    oauth2: { enabled: boolean; providers: string[]; message: string }
    external: { enabled: boolean; message: string }
  }
} {
  return {
    auth: {
      passkeys: {
        enabled: false,
        message: 'Passkeys are planned for a later auth release.',
      },
      oauth2: {
        enabled: false,
        providers: [],
        message: 'OAuth2 will be delegated to service-maestro / Kanidm / Authentik.',
      },
      external: {
        enabled: false,
        message:
          'Embed passthrough is designed for signed service-maestro assertions; the verifier is the next auth step.',
      },
    },
  }
}

function settingsSummary(config: XRemoteConfig, userCount: number): unknown {
  return {
    mixer: config.mixer ?? 'x32',
    desk: {
      mode: config.deskMode,
      host: config.deskHost,
      port: config.deskPort,
    },
    web: { host: config.webHost, port: config.webPort },
    osc: {
      host: config.oscHost,
      port: config.oscPort,
      listeners: config.oscListeners,
    },
    defaultRole: config.defaultRole,
    acl: config.acl.map((rule) => ({
      cidr: rule.cidr,
      role: rule.role,
      label: rule.label ?? '',
    })),
    meterBanks: config.meterBanks,
    wled: {
      enabled: config.wled.enabled,
      protocol: config.wled.protocol,
      host: config.wled.host,
      leds: config.wled.leds,
    },
    clientTtlSeconds: config.clientTtlSeconds,
    snapshotOnStart: config.snapshotOnStart,
    logLevel: config.logLevel,
    users: userCount,
    auth: authSummary().auth,
  }
}

async function fetchFlowsHealth(
  flowsUrl: string,
): Promise<{ ok: boolean; state?: string; message?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1000)
  try {
    const response = await fetch(`${flowsUrl}/health`, {
      signal: controller.signal,
    })
    if (!response.ok) return { ok: false, message: `HTTP ${response.status}` }
    const data = (await response.json()) as {
      ok?: boolean
      status?: { state?: string; message?: string }
    }
    return {
      ok: data.ok === true,
      state: data.status?.state,
      message: data.status?.message,
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

function admin(user: AuthUser, res: ServerResponse): boolean {
  if (user.role === 'admin') return true
  sendJson(res, { error: 'admin role required' }, 403)
  return false
}

function validName(name: string): boolean {
  return /^[\w .@-]{1,48}$/.test(name)
}

function methodNotAllowed(res: ServerResponse): void {
  res.writeHead(405)
  res.end()
}

function badRequest(res: ServerResponse, message: string): void {
  sendJson(res, { error: message }, 400)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('request body is too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('invalid JSON body')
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type { UserConfig }
