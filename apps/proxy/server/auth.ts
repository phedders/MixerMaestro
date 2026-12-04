import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AppPermissions, Role } from '../../../packages/core/xremote.ts'
import type { UserConfig } from './config.ts'
import {
  ASSERTION_HEADER,
  verifyAssertion,
  type AssertionResult,
} from './assertion.ts'

export const SESSION_COOKIE = 'xremote_session'

export interface AuthUser {
  name: string
  role: Role
  /** Present for assertion-backed users; local users derive grants from role. */
  permissions?: AppPermissions
}

interface SessionPayload {
  v: 1
  u: string
  exp: number
  p?: AppPermissions
}

interface FailureRecord {
  count: number
  resetAt: number
}

const MAX_FAILURES = 8
const FAILURE_WINDOW_MS = 5 * 60 * 1000

export type LoginResult =
  | { ok: true; user: AuthUser }
  | { ok: false; error: 'invalid' | 'rate' }

export class Auth {
  private readonly users: UserConfig[]
  private tokens: { user: UserConfig; digest: Buffer }[]
  private readonly secret: Buffer
  private readonly ttlMs: number
  private readonly assertionSecret: string
  private readonly failures = new Map<string, FailureRecord>()

  constructor(
    users: UserConfig[],
    secret: string,
    ttlHours: number,
    assertionSecret = '',
  ) {
    this.users = users
    this.assertionSecret = assertionSecret
    this.tokens = users.map((user) => ({
      user,
      digest: createHash('sha256').update(user.token).digest(),
    }))
    this.secret = Buffer.from(secret, 'utf8')
    this.ttlMs = ttlHours * 60 * 60 * 1000
  }

  listUsers(): AuthUser[] {
    return this.users
      .map((user) => ({ name: user.name, role: user.role }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  usersForConfig(): UserConfig[] {
    return this.users.map((user) => ({ ...user }))
  }

  replaceUsers(users: UserConfig[]): void {
    this.users.splice(0, this.users.length, ...users.map((user) => ({ ...user })))
    this.refreshTokens()
  }

  adminCount(): number {
    return this.users.filter((user) => user.role === 'admin').length
  }

  findUser(name: string): AuthUser | null {
    const user = this.users.find((candidate) => candidate.name === name)
    return user ? { name: user.name, role: user.role } : null
  }

  createUser(name: string, role: Role): { user: AuthUser; token: string } {
    if (this.users.some((user) => user.name === name)) {
      throw new Error(`user ${name} already exists`)
    }
    const token = this.freshToken()
    const user: UserConfig = { name, role, token }
    this.users.push(user)
    this.refreshTokens()
    return { user: { name, role }, token }
  }

  updateUser(
    name: string,
    changes: { role?: Role; rotateToken?: boolean; token?: string },
  ): { user: AuthUser; token?: string } | null {
    const user = this.users.find((candidate) => candidate.name === name)
    if (!user) return null
    if (changes.role) user.role = changes.role
    let token: string | undefined
    if (changes.token) {
      const value = changes.token.trim()
      if (value.length < 8) throw new Error('token must be at least 8 characters')
      user.token = value
      token = value
    } else if (changes.rotateToken) {
      token = this.freshToken()
      user.token = token
    }
    this.refreshTokens()
    return {
      user: { name: user.name, role: user.role },
      ...(token ? { token } : {}),
    }
  }

  deleteUser(name: string): boolean {
    const index = this.users.findIndex((user) => user.name === name)
    if (index < 0) return false
    this.users.splice(index, 1)
    this.refreshTokens()
    return true
  }

  private freshToken(): string {
    for (;;) {
      const token = randomBytes(18).toString('base64url')
      if (!this.users.some((user) => user.token === token)) return token
    }
  }

  private refreshTokens(): void {
    this.tokens = this.users.map((user) => ({
      user,
      digest: createHash('sha256').update(user.token).digest(),
    }))
  }

  login(token: string, ip: string): LoginResult {
    if (!token) return { ok: false, error: 'invalid' }
    if (this.isRateLimited(ip)) return { ok: false, error: 'rate' }

    const digest = createHash('sha256').update(token).digest()
    let match: UserConfig | null = null
    for (const entry of this.tokens) {
      if (timingSafeEqual(digest, entry.digest)) {
        match = entry.user
        break
      }
    }

    if (!match) {
      this.recordFailure(ip)
      return { ok: false, error: 'invalid' }
    }

    this.failures.delete(ip)
    return { ok: true, user: { name: match.name, role: match.role } }
  }

  /** Sign a session cookie value for a logged-in user. */
  issue(user: AuthUser, ttlMs = this.ttlMs): string {
    const payload: SessionPayload = {
      v: 1,
      u: user.name,
      exp: Date.now() + Math.max(1, ttlMs),
      ...(user.permissions ? { p: user.permissions } : {}),
    }
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    const signature = this.sign(body)
    return `${body}.${signature}`
  }

  /** Validate a session cookie value and return the current user record. */
  verify(session: string): AuthUser | null {
    const dot = session.indexOf('.')
    if (dot <= 0) return null
    const body = session.slice(0, dot)
    const signature = session.slice(dot + 1)
    const expected = this.sign(body)
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return null
    }

    let payload: SessionPayload
    try {
      payload = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as SessionPayload
    } catch {
      return null
    }
    if (payload?.v !== 1 || typeof payload.u !== 'string') return null
    if (!Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null

    if (payload.p && typeof payload.p === 'object') {
      const grants: AppPermissions = {
        main: 'none',
        flows: 'none',
        proxy: 'none',
        mixer: 'none',
        surfaces: 'none',
      }
      for (const app of Object.keys(grants) as Array<keyof AppPermissions>) {
        const grant = (payload.p as Record<string, unknown>)[app]
        if (
          grant === 'none' ||
          grant === 'view' ||
          grant === 'control' ||
          grant === 'admin'
        ) {
          grants[app] = grant
        }
      }
      if (Object.values(grants).some((grant) => grant !== 'none')) {
        return { name: payload.u, role: roleFromGrants(grants), permissions: grants }
      }
    }

    const user = this.users.find((candidate) => candidate.name === payload.u)
    if (!user) return null
    return { name: user.name, role: user.role }
  }

  cookieFor(session: string, secure: boolean, maxAgeSeconds?: number): string {
    const parts = [
      `${SESSION_COOKIE}=${session}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSeconds ?? Math.round(this.ttlMs / 1000)}`,
    ]
    if (secure) parts.push('Secure')
    return parts.join('; ')
  }

  clearCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  }

  userFromRequest(req: IncomingMessage): AuthUser | null {
    const header = req.headers[ASSERTION_HEADER]
    const headerToken = Array.isArray(header) ? header[0] : header
    if (headerToken) {
      const assertion = this.assertionFromToken(headerToken.trim())
      if (assertion) return assertion.user
    }

    const session = this.sessionFromRequest(req)
    if (!session) return null

    const verified = this.verify(session)
    if (verified) return verified

    const assertion = this.assertionFromToken(session)
    if (assertion) return assertion.user

    // Allow a raw user token as a bearer credential for scripts. Browser
    // sessions always use the signed cookie.
    if (req.headers.authorization?.startsWith('Bearer ')) {
      const ip = req.socket.remoteAddress ?? 'unknown'
      const result = this.login(req.headers.authorization.slice(7).trim(), ip)
      if (result.ok) return result.user
    }
    return null
  }

  /** Verify a Service Maestro assertion presented directly. */
  assertionFromToken(token: string): AssertionResult | null {
    if (!this.assertionSecret) return null
    return verifyAssertion(token, this.assertionSecret)
  }

  hasAssertionSecret(): boolean {
    return Boolean(this.assertionSecret)
  }

  /** Session cookie lifetime in seconds, capped elsewhere when needed. */
  sessionTtlSeconds(): number {
    return Math.round(this.ttlMs / 1000)
  }

  sessionFromRequest(req: IncomingMessage): string | null {
    const header = req.headers.authorization
    if (header?.startsWith('Bearer ')) {
      const token = header.slice(7).trim()
      if (token) return token
    }

    const cookie = req.headers.cookie
    if (cookie) {
      for (const part of cookie.split(';')) {
        const separator = part.indexOf('=')
        if (separator < 0) continue
        if (part.slice(0, separator).trim() !== SESSION_COOKIE) continue
        try {
          return decodeURIComponent(part.slice(separator + 1).trim())
        } catch {
          return null
        }
      }
    }

    // The WebSocket handshake cannot set custom headers from every browser, so
    // allow a token in the query string there.
    const url = new URL(req.url ?? '/', 'http://localhost')
    const query = url.searchParams.get('token')
    return query?.trim() || null
  }

  isSecureRequest(req: IncomingMessage): boolean {
    if ((req.socket as { encrypted?: boolean }).encrypted) return true
    return req.headers['x-forwarded-proto'] === 'https'
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url')
  }

  private isRateLimited(ip: string): boolean {
    const record = this.failures.get(ip)
    if (!record) return false
    if (Date.now() > record.resetAt) {
      this.failures.delete(ip)
      return false
    }
    return record.count >= MAX_FAILURES
  }

  private recordFailure(ip: string): void {
    const now = Date.now()
    const record = this.failures.get(ip)
    if (!record || now > record.resetAt) {
      this.failures.set(ip, { count: 1, resetAt: now + FAILURE_WINDOW_MS })
      return
    }
    record.count += 1
  }
}

function roleFromGrants(grants: AppPermissions): Role {
  if (Object.values(grants).includes('admin')) return 'admin'
  if (
    grants.mixer === 'control' ||
    grants.proxy === 'control' ||
    grants.surfaces === 'control'
  ) {
    return 'operator'
  }
  return 'viewer'
}
