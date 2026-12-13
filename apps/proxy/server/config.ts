import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import {
  isRole,
  type AclInfo,
  type DeskHistoryEntry,
  type DeskMode,
  type Role,
} from '../../../packages/core/xremote.ts'
import {
  isMixerId,
  parseMixerId,
  profileForMixer,
  type MixerId,
} from '../../../packages/core/mixers.ts'
import { normalizeWledConfig, type WledConfig } from './wled.ts'
import type { SurfaceSystemConfig } from '../../../packages/core/surfaces.ts'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface AclRule extends AclInfo {
  label?: string
}

export interface UserConfig {
  name: string
  role: Role
  token: string
}

export interface XRemoteConfig {
  webHost: string
  webPort: number
  oscHost: string
  oscPort: number
  /** Additional or replacement downstream OSC listeners (host[:port]). */
  oscListeners: string[]
  /** Address advertised in /xinfo and /status; empty means the route source. */
  advertiseHost: string
  /** Display name advertised to controllers; empty appends " (Proxy)". */
  advertiseName: string
  /** Model string advertised in /xinfo; empty keeps the console model. */
  advertiseModel: string
  deskHost: string
  deskPort: number
  deskMode: DeskMode
  mixer?: MixerId
  deskHistory: DeskHistoryEntry[]
  wled: WledConfig
  /** Optional MIDI control-surface runtime; absent disables it. */
  surfaces?: SurfaceSystemConfig
  defaultRole: Role
  acl: AclRule[]
  users: UserConfig[]
  sessionTtlHours: number
  sessionSecret: string
  /** Shared HS256 secret for signed Service Maestro assertions. Empty disables. */
  serviceMaestroSecret: string
  /** Origins allowed to embed Mixer Maestro; empty means same-origin only. */
  frameAncestors: string[]
  /** Optional TLS certificate/key. Both must be set to enable HTTPS. */
  tlsCertFile?: string
  tlsKeyFile?: string
  clientTtlSeconds: number
  maxUdpClients: number
  meterBanks: number[]
  meterIntervalMs: number
  xremoteIntervalMs: number
  snapshotOnStart: boolean
  refreshIntervalSeconds: number
  logLevel: LogLevel
}

export interface LoadedConfig {
  config: XRemoteConfig
  source: string
  generatedAdminToken?: string
  warnings: string[]
}

export interface ParsedCidr {
  address: string
  prefix: number
  family: 'ipv4' | 'ipv6'
}

const DEFAULT_CONFIG_FILE = 'mixer-maestro.config.json'

export function loadConfig(
  path = process.env.MIXER_MAESTRO_CONFIG ?? process.env.XREMOTE_CONFIG ?? DEFAULT_CONFIG_FILE,
): LoadedConfig {
  const warnings: string[] = []
  const explicit = Boolean(process.env.MIXER_MAESTRO_CONFIG ?? process.env.XREMOTE_CONFIG)
  let raw: Record<string, unknown> = {}
  let source = 'defaults'

  if (existsSync(path)) {
    source = path
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      throw new Error(
        `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(
        `cannot parse ${path}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (!isRecord(parsed)) {
      throw new Error(`${path} must contain a JSON object`)
    }
    raw = parsed
  } else if (explicit) {
    throw new Error(`config file not found: ${path}`)
  }

  if (raw.mixer !== undefined && !isMixerId(raw.mixer)) {
    throw new Error('mixer must be x32, xair, wing or sq')
  }
  const mixer = parseMixerId(raw.mixer)
  const defaultOscPort =
    mixer === 'xair' ? 10024 : mixer === 'wing' ? 2223 : 10023
  const config: XRemoteConfig = {
    webHost: optionalString(raw.webHost) ?? '0.0.0.0',
    webPort: optionalNumber(raw.webPort) ?? 8091,
    oscHost: optionalString(raw.oscHost) ?? '0.0.0.0',
    oscPort: optionalNumber(raw.oscPort) ?? defaultOscPort,
    oscListeners: parseOscListeners(raw.oscListeners, defaultOscPort),
    advertiseHost: optionalString(raw.advertiseHost) ?? '',
    advertiseName: optionalString(raw.advertiseName) ?? '',
    advertiseModel: optionalString(raw.advertiseModel) ?? '',
    deskHost: '',
    deskPort: profileForMixer(mixer).defaultPort,
    deskMode: 'live',
    mixer,
    deskHistory: [],
    defaultRole: parseRole(raw.defaultRole, 'defaultRole') ?? 'viewer',
    acl: parseAcl(raw.acl),
    users: parseUsers(raw.users),
    wled: normalizeWledConfig(raw.wled),
    surfaces: parseSurfaces(raw.surfaces),
    sessionTtlHours: optionalNumber(raw.sessionTtlHours) ?? 12,
    sessionSecret: optionalString(raw.sessionSecret) ?? '',
    serviceMaestroSecret: optionalString(raw.serviceMaestroSecret) ?? '',
    frameAncestors: parseFrameAncestors(raw.frameAncestors),
    tlsCertFile: optionalString(raw.tlsCertFile) ?? '',
    tlsKeyFile: optionalString(raw.tlsKeyFile) ?? '',
    clientTtlSeconds: optionalNumber(raw.clientTtlSeconds) ?? 60,
    maxUdpClients: optionalNumber(raw.maxUdpClients) ?? 64,
    meterBanks: parseMeterBanks(raw.meterBanks),
    meterIntervalMs: optionalNumber(raw.meterIntervalMs) ?? 7000,
    xremoteIntervalMs: optionalNumber(raw.xremoteIntervalMs) ?? 1500,
    snapshotOnStart: optionalBoolean(raw.snapshotOnStart) ?? true,
    refreshIntervalSeconds: optionalNumber(raw.refreshIntervalSeconds) ?? 0,
    logLevel: parseLogLevel(raw.logLevel) ?? 'info',
  }

  if (raw.demo === true) config.deskMode = 'demo'
  if (typeof raw.desk === 'string') {
    applyDesk(config, raw.desk)
  }
  const hadDeskHistory = raw.deskHistory !== undefined
  config.deskHistory = parseDeskHistory(raw.deskHistory)
  if (
    !hadDeskHistory &&
    config.deskMode === 'live' &&
    config.deskHost
  ) {
    config.deskHistory.push({
      host: config.deskHost,
      port: config.deskPort,
      autoConnect: true,
    })
  }

  // Environment overrides are intentionally small and obvious; everything else
  // belongs in the JSON file.
  applyEnv(config)
  applyNumberEnv(config, warnings)

  if (config.sessionSecret.length === 0) {
    config.sessionSecret = randomBytes(32).toString('hex')
    warnings.push(
      'sessionSecret was not configured; a random one is generated at startup and sessions end on restart',
    )
  }

  if (config.deskMode === 'live' && !config.deskHost && source === 'defaults') {
    config.deskMode = 'demo'
    warnings.push(
      'no desk configured; starting in demo mode. Set "desk" in mixer-maestro.config.json or MIXER_MAESTRO_DESK for a live console.',
    )
  }

  const envAdminToken = env('ADMIN_TOKEN')?.trim()
  if (envAdminToken !== undefined && envAdminToken.length < 8) {
    throw new Error('MIXER_MAESTRO_ADMIN_TOKEN must be at least 8 characters')
  }

  let generatedAdminToken: string | undefined
  if (config.users.length === 0 && !envAdminToken) {
    generatedAdminToken = randomBytes(18).toString('base64url')
    config.users.push({ name: 'admin', role: 'admin', token: generatedAdminToken })
    warnings.push('no users configured; generated an admin token')
  }

  if (envAdminToken) {
    const existing = config.users.find((user) => user.name === 'admin')
    if (existing) {
      existing.token = envAdminToken
      existing.role = 'admin'
    } else {
      config.users.push({ name: 'admin', role: 'admin', token: envAdminToken })
    }
  }

  if (!config.users.some((user) => user.role === 'admin')) {
    warnings.push('no admin user is configured; settings and client access cannot be managed')
  }

  validate(config)
  return { config, source, generatedAdminToken, warnings }
}

export function saveWled(pathname: string, wled: WledConfig): void {
  saveConfigValues(pathname, { wled })
}

export function saveDeskHistory(
  pathname: string,
  history: DeskHistoryEntry[],
): void {
  saveConfigValues(pathname, { deskHistory: history })
}

export function saveSurfaces(
  pathname: string,
  surfaces: SurfaceSystemConfig | undefined,
): void {
  saveConfigValues(pathname, { surfaces })
}

export function saveUsers(pathname: string, users: UserConfig[]): void {
  let raw: Record<string, unknown> = {}
  if (existsSync(pathname)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(pathname, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>
      }
    } catch {
      throw new Error(`cannot update ${pathname}: existing config is not valid JSON`)
    }
  }
  raw.users = users
  writeConfig(pathname, raw)
}

function saveConfigValues(
  pathname: string,
  values: Record<string, unknown>,
): void {
  let raw: Record<string, unknown> = {}
  if (existsSync(pathname)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(pathname, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>
      }
    } catch {
      throw new Error(`cannot update ${pathname}: existing config is not valid JSON`)
    }
  }
  Object.assign(raw, values)
  writeConfig(pathname, raw)
}

/**
 * Write the config in place. Containers may bind-mount a single file, where
 * creating a sibling temporary file and renaming is not permitted.
 */
function writeConfig(pathname: string, value: Record<string, unknown>): void {
  writeFileSync(pathname, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
}

export function applyDesk(config: XRemoteConfig, value: string): void {
  const defaultPort = profileForMixer(config.mixer).defaultPort
  if (value === 'demo') {
    config.deskMode = 'demo'
    config.deskHost = ''
    config.deskPort = defaultPort
    return
  }
  config.deskMode = 'live'
  const parsed = parseHostPort(value, defaultPort)
  config.deskHost = parsed.host
  config.deskPort = parsed.port
}

function parseOscListeners(value: unknown, defaultPort: number): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new Error('oscListeners must be an array of host[:port] strings')
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new Error(`oscListeners[${index}] must be a host[:port] string`)
    }
    parseHostPort(entry, defaultPort)
    return entry.trim()
  })
}

export function parseHostPort(value: string, defaultPort = 10023): {
  host: string
  port: number
} {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('desk address is empty')

  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    if (end < 0) throw new Error(`invalid desk address: ${value}`)
    const host = trimmed.slice(1, end)
    const rest = trimmed.slice(end + 1)
    const port = rest.startsWith(':')
      ? parsePort(rest.slice(1), 'desk port')
      : defaultPort
    return { host, port }
  }

  const colon = trimmed.lastIndexOf(':')
  if (colon > -1 && trimmed.indexOf(':') === colon) {
    return {
      host: trimmed.slice(0, colon),
      port: parsePort(trimmed.slice(colon + 1), 'desk port'),
    }
  }
  return { host: trimmed, port: defaultPort }
}

export function parseCidr(cidr: string): ParsedCidr | null {
  const [address, prefixText, extra] = cidr.trim().split('/')
  if (extra !== undefined) return null
  const version = isIP(address)
  if (version === 0) return null
  const family = version === 6 ? 'ipv6' : 'ipv4'
  const max = family === 'ipv6' ? 128 : 32
  const prefix = prefixText === undefined ? max : Number(prefixText)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null
  return { address, prefix, family }
}

function env(name: string): string | undefined {
  return process.env[`MIXER_MAESTRO_${name}`] ?? process.env[`XREMOTE_${name}`]
}

function applyEnv(config: XRemoteConfig): void {
  const mixer = env('MIXER')?.trim()
  if (mixer) {
    if (!isMixerId(mixer)) {
      throw new Error('MIXER_MAESTRO_MIXER must be x32, xair, wing or sq')
    }
    config.mixer = mixer
    config.deskPort = profileForMixer(mixer).defaultPort
  }

  const desk = env('DESK')?.trim()
  if (desk) applyDesk(config, desk)

  const host = env('WEB_HOST')?.trim()
  if (host) config.webHost = host

  const oscHost = env('OSC_HOST')?.trim()
  if (oscHost) config.oscHost = oscHost

  const oscListeners = env('OSC_LISTENERS')?.trim()
  if (oscListeners) {
    config.oscListeners = oscListeners
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
  }

  const advertiseHost = env('ADVERTISE_HOST')?.trim()
  if (advertiseHost) config.advertiseHost = advertiseHost

  const advertiseName = env('ADVERTISE_NAME')?.trim()
  if (advertiseName) config.advertiseName = advertiseName

  const advertiseModel = env('ADVERTISE_MODEL')?.trim()
  if (advertiseModel) config.advertiseModel = advertiseModel

  const secret = env('SESSION_SECRET')?.trim()
  if (secret) config.sessionSecret = secret

  const serviceMaestroSecret =
    env('SERVICE_MAESTRO_SECRET')?.trim() ?? env('SM_MIXER_MAESTRO_SECRET')?.trim()
  if (serviceMaestroSecret) config.serviceMaestroSecret = serviceMaestroSecret

  const frameAncestors = env('FRAME_ANCESTORS')?.trim()
  if (frameAncestors) {
    config.frameAncestors = frameAncestors
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
  }

  const tlsCertFile = env('TLS_CERT_FILE')?.trim()
  if (tlsCertFile) config.tlsCertFile = tlsCertFile
  const tlsKeyFile = env('TLS_KEY_FILE')?.trim()
  if (tlsKeyFile) config.tlsKeyFile = tlsKeyFile

  const role = env('DEFAULT_ROLE')?.trim()
  if (role) {
    if (!isRole(role)) {
      throw new Error('MIXER_MAESTRO_DEFAULT_ROLE must be viewer, operator or admin')
    }
    config.defaultRole = role
  }

  const level = env('LOG_LEVEL')?.trim()
  if (level) {
    const parsed = parseLogLevel(level)
    if (!parsed) throw new Error('MIXER_MAESTRO_LOG_LEVEL must be debug, info, warn or error')
    config.logLevel = parsed
  }

  if (env('DEMO') === '1' || env('DEMO') === 'true') {
    config.deskMode = 'demo'
    config.deskHost = ''
  }
}

function applyNumberEnv(config: XRemoteConfig, warnings: string[]): void {
  const webPort = env('WEB_PORT')
  if (webPort) config.webPort = parsePort(webPort, 'MIXER_MAESTRO_WEB_PORT')

  const oscPort = env('OSC_PORT')
  if (oscPort) config.oscPort = parsePort(oscPort, 'MIXER_MAESTRO_OSC_PORT')

  const ttl = env('SESSION_TTL_HOURS')
  if (ttl) config.sessionTtlHours = Number(ttl)

  if (config.sessionSecret.length > 0 && config.sessionSecret.length < 16) {
    warnings.push('sessionSecret is short; use at least 32 random characters')
  }
  if (Boolean(config.tlsCertFile) !== Boolean(config.tlsKeyFile)) {
    throw new Error('tlsCertFile and tlsKeyFile must both be set to enable HTTPS')
  }
  if (
    config.serviceMaestroSecret.length > 0 &&
    config.serviceMaestroSecret.length < 16
  ) {
    warnings.push(
      'serviceMaestroSecret is short; use the same long random secret as Service Maestro',
    )
  }
}

function parseFrameAncestors(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= 300)
    .slice(0, 20)
}

function validate(config: XRemoteConfig): void {
  if (config.webPort < 0 || config.webPort > 65535) {
    throw new Error('webPort must be between 0 and 65535')
  }
  if (config.oscPort < 0 || config.oscPort > 65535) {
    throw new Error('oscPort must be between 0 and 65535')
  }
  if (config.deskPort < 1 || config.deskPort > 65535) {
    throw new Error('deskPort must be between 1 and 65535')
  }
  if (config.deskMode === 'live' && !config.deskHost) {
    throw new Error(
      'no desk configured: set "desk": "192.168.1.100:10023" (or "demo") in the config or MIXER_MAESTRO_DESK',
    )
  }
  if (
    !Number.isFinite(config.sessionTtlHours) ||
    config.sessionTtlHours <= 0 ||
    config.sessionTtlHours > 24 * 365
  ) {
    throw new Error('sessionTtlHours must be between 1 and 8760')
  }
  if (config.clientTtlSeconds < 30) {
    throw new Error('clientTtlSeconds must be at least 30')
  }
  if (config.maxUdpClients < 1 || config.maxUdpClients > 4096) {
    throw new Error('maxUdpClients must be between 1 and 4096')
  }
  if (config.meterIntervalMs < 1000) {
    throw new Error('meterIntervalMs must be at least 1000')
  }
  if (config.xremoteIntervalMs < 250) {
    throw new Error('xremoteIntervalMs must be at least 250')
  }
  if (config.refreshIntervalSeconds < 0) {
    throw new Error('refreshIntervalSeconds must not be negative')
  }
  if (config.advertiseHost && !isIP(config.advertiseHost)) {
    throw new Error('advertiseHost must be an IP address')
  }
  for (const listener of config.oscListeners) {
    parseHostPort(listener, config.oscPort)
  }
  normalizeWledConfig(config.wled)
  if (config.users.length > 64) {
    throw new Error('at most 64 users are supported')
  }

  const names = new Set<string>()
  for (const user of config.users) {
    if (!/^[\w .@-]{1,48}$/.test(user.name)) {
      throw new Error(`invalid user name: ${user.name}`)
    }
    if (names.has(user.name)) {
      throw new Error(`duplicate user name: ${user.name}`)
    }
    names.add(user.name)
    if (user.token.length < 8) {
      throw new Error(`token for user ${user.name} is too short (min 8 characters)`)
    }
    if (user.token.length > 512) {
      throw new Error(`token for user ${user.name} is too long (max 512 characters)`)
    }
  }

  for (const rule of config.acl) {
    if (!parseCidr(rule.cidr)) {
      throw new Error(`invalid ACL CIDR: ${rule.cidr}`)
    }
  }
}

function parseDeskHistory(value: unknown): DeskHistoryEntry[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('deskHistory must be an array')
  const seen = new Set<string>()
  const out: DeskHistoryEntry[] = []
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw new Error(`deskHistory[${index}] must be an object`)
    const host = optionalString(entry.host)
    const port = optionalNumber(entry.port) ?? 10023
    if (!host) throw new Error(`deskHistory[${index}].host is required`)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`deskHistory[${index}].port is invalid`)
    }
    const key = `${host}:${port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      host,
      port,
      autoConnect: entry.autoConnect === true,
      ...(optionalString(entry.name) ? { name: optionalString(entry.name) } : {}),
      ...(optionalString(entry.model) ? { model: optionalString(entry.model) } : {}),
      ...(typeof entry.lastConnectedAt === 'number'
        ? { lastConnectedAt: entry.lastConnectedAt }
        : {}),
    })
  }
  return out
}

function parseUsers(value: unknown): UserConfig[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('users must be an array')
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`users[${index}] must be an object`)
    const name = optionalString(entry.name)
    const token = optionalString(entry.token)
    const role = parseRole(entry.role, `users[${index}].role`)
    if (!name) throw new Error(`users[${index}].name is required`)
    if (!token) throw new Error(`users[${index}].token is required`)
    if (!role) throw new Error(`users[${index}].role is required`)
    return { name, role, token }
  })
}

function parseAcl(value: unknown): AclRule[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('acl must be an array')
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`acl[${index}] must be an object`)
    const cidr = optionalString(entry.cidr)
    const role = parseRole(entry.role, `acl[${index}].role`)
    const label = optionalString(entry.label)
    if (!cidr) throw new Error(`acl[${index}].cidr is required`)
    if (!role) throw new Error(`acl[${index}].role is required`)
    if (!parseCidr(cidr)) throw new Error(`acl[${index}].cidr is not a valid CIDR`)
    return label ? { cidr, role, label } : { cidr, role }
  })
}

function parseMeterBanks(value: unknown): number[] {
  if (value === undefined) return [2, 4, 9]
  if (!Array.isArray(value)) throw new Error('meterBanks must be an array')
  const banks = value.map((bank) => {
    if (typeof bank !== 'number' || !Number.isInteger(bank) || bank < 0 || bank > 15) {
      throw new Error('meterBanks may only contain integers from 0 to 15')
    }
    return bank
  })
  return [...new Set(banks)]
}

function parseSurfaces(value: unknown): SurfaceSystemConfig | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new Error('surfaces must be an object')
  }
  if (!Array.isArray(value.units) || !Array.isArray(value.modes)) {
    throw new Error('surfaces must contain units and modes arrays')
  }
  return value as unknown as SurfaceSystemConfig
}

function parseRole(value: unknown, field: string): Role | null {
  if (value === undefined) return null
  if (!isRole(value)) {
    throw new Error(`${field} must be viewer, operator or admin`)
  }
  return value
}

function parseLogLevel(value: unknown): LogLevel | null {
  if (value === undefined) return null
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') {
    return value
  }
  throw new Error('logLevel must be debug, info, warn or error')
}

function parsePort(value: string, field: string): number {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${field} must be a port number`)
  }
  return port
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') return undefined
  return value.trim()
}

function optionalNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return value
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
