import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Role } from '../../../packages/core/xremote.ts'
import type { UserConfig } from './config.ts'

export const SESSION_COOKIE = 'xremote_session'

export interface AuthUser {
  name: string
  role: Role
}

interface SessionPayload {
  v: 1
  u: string
  exp: number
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
  private readonly failures = new Map<string, FailureRecord>()

  constructor(users: UserConfig[], secret: string, ttlHours: number) {
    this.users = users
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
  issue(user: AuthUser): string {
    const payload: SessionPayload = {
      v: 1,
      u: user.name,
      exp: Date.now() + this.ttlMs,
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
    const session = this.sessionFromRequest(req)
    if (!session) return null

    const verified = this.verify(session)
    if (verified) return verified

    // Allow a raw user token as a bearer credential for scripts. Browser
    // sessions always use the signed cookie.
    const header = req.headers.authorization
    if (header?.startsWith('Bearer ')) {
      const ip = req.socket.remoteAddress ?? 'unknown'
      const result = this.login(header.slice(7).trim(), ip)
      if (result.ok) return result.user
    }
    return null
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
