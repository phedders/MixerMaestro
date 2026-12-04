import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  APPS,
  permissionsForRole,
  type AppGrant,
  type AppId,
  type AppPermissions,
  type Role,
} from '../../../packages/core/xremote.ts'
import type { AuthUser } from './auth.ts'

export const ASSERTION_HEADER = 'x-mixer-maestro-assertion'
export const ASSERTION_ISSUER = 'service-maestro'
export const ASSERTION_AUDIENCE = 'mixer-maestro'
const MAX_CLOCK_SKEW_SECONDS = 60

interface AssertionClaims {
  iss?: unknown
  aud?: unknown
  sub?: unknown
  username?: unknown
  iat?: unknown
  nbf?: unknown
  exp?: unknown
  jti?: unknown
  mixerMaestro?: unknown
}

export interface AssertionResult {
  user: AuthUser
  expiresAt: number
}

function decodeJson(value: string): unknown {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

function isGrant(value: unknown): value is AppGrant {
  return value === 'none' || value === 'view' || value === 'control' || value === 'admin'
}

function normalizeGrants(value: unknown): AppPermissions {
  const grants: AppPermissions = {
    main: 'none',
    flows: 'none',
    proxy: 'none',
    mixer: 'none',
    surfaces: 'none',
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return grants
  for (const app of APPS) {
    const grant = (value as Record<string, unknown>)[app]
    if (isGrant(grant)) grants[app as AppId] = grant
  }
  return grants
}

function roleFromGrants(grants: AppPermissions): Role {
  if (Object.values(grants).includes('admin')) return 'admin'
  if (APPS.some((app) => grants[app] === 'control')) return 'operator'
  return 'viewer'
}

function audienceMatches(value: unknown): boolean {
  if (value === ASSERTION_AUDIENCE) return true
  return Array.isArray(value) && value.includes(ASSERTION_AUDIENCE)
}

/**
 * Verify a Service Maestro HS256 assertion. The secret is shared with Service
 * Maestro; signature verification is mandatory even when the assertion arrives
 * through a trusted reverse proxy.
 */
export function verifyAssertion(
  token: string,
  secret: string,
  nowMs = Date.now(),
): AssertionResult | null {
  if (!secret || !token) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [headerPart, payloadPart, signaturePart] = parts

  const header = decodeJson(headerPart)
  if (!header || typeof header !== 'object' || Array.isArray(header)) return null
  if ((header as { alg?: unknown }).alg !== 'HS256') return null

  const expected = createHmac('sha256', secret)
    .update(`${headerPart}.${payloadPart}`)
    .digest('base64url')
  const actual = Buffer.from(signaturePart, 'utf8')
  const wanted = Buffer.from(expected, 'utf8')
  if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
    return null
  }

  const claims = decodeJson(payloadPart) as AssertionClaims | null
  if (!claims || typeof claims !== 'object') return null
  if (claims.iss !== ASSERTION_ISSUER) return null
  if (!audienceMatches(claims.aud)) return null

  const now = Math.floor(nowMs / 1000)
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return null
  if (claims.exp <= now - MAX_CLOCK_SKEW_SECONDS) return null
  if (typeof claims.iat === 'number' && claims.iat > now + MAX_CLOCK_SKEW_SECONDS) {
    return null
  }
  if (typeof claims.nbf === 'number' && claims.nbf > now + MAX_CLOCK_SKEW_SECONDS) {
    return null
  }

  const name =
    typeof claims.username === 'string' && claims.username.trim()
      ? claims.username.trim()
      : typeof claims.sub === 'string'
        ? claims.sub.trim()
        : ''
  if (!name) return null
  if (typeof claims.sub === 'string' && !claims.sub.trim()) return null

  const permissions = normalizeGrants(claims.mixerMaestro)
  if (permissions.main === 'none' && APPS.every((app) => permissions[app] === 'none')) {
    return null
  }

  return {
    user: {
      name,
      role: roleFromGrants(permissions),
      permissions,
    },
    expiresAt: claims.exp * 1000,
  }
}

export function grantsForRole(role: Role): AppPermissions {
  return permissionsForRole(role)
}
