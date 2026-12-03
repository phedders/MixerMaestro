/**
 * Types and small helpers shared by the mixer-maestro proxy, its HTTP API and
 * the browser UI. Kept separate from `types.ts` so the signal-flow app never
 * has to know about roles, sessions or writable parameters.
 */
import type { OscArgument, OscMessage } from './osc.ts'

export const ROLES = ['viewer', 'operator', 'admin'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_RANK: Record<Role, number> = {
  viewer: 0,
  operator: 1,
  admin: 2,
}

export const ROLE_LABEL: Record<Role, string> = {
  viewer: 'View only',
  operator: 'Live control',
  admin: 'Full control',
}

export const ROLE_SUMMARY: Record<Role, string> = {
  viewer: 'Can watch the desk, meter it and read any parameter.',
  operator: 'Can also move faders, mute, pan and change sends on channels, buses, matrices, mains and DCAs.',
  admin: 'Can change every setting, recall scenes, manage clients and send raw OSC.',
}

export function isRole(value: unknown): value is Role {
  return value === 'viewer' || value === 'operator' || value === 'admin'
}

export function roleAtLeast(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum]
}

/** Argument value with its OSC type preserved. */
export type ParamArgType = 'i' | 'f' | 's'

export interface ParamArg {
  type: ParamArgType
  value: number | string
}

export interface ParamEntry {
  address: string
  args: ParamArg[]
}

export interface MeterFrame {
  bank: number
  /** Linear amplitude, 0..8ish. The UI converts to dB for display. */
  values: number[]
}

export type DeskMode = 'live' | 'demo'
export type DeskLinkState = 'connecting' | 'ready' | 'error' | 'offline'

export interface DeskIdentity {
  name: string
  model: string
  firmware: string
  host: string
  port: number
}

export interface RefreshProgress {
  running: boolean
  done: number
  total: number
}

export interface DeskHistoryEntry {
  host: string
  port: number
  autoConnect: boolean
  name?: string
  model?: string
  lastConnectedAt?: number
}

export interface DeskRetryState {
  attempt: number
  delayMs: number
  nextRetryAt: number
}

export interface XRemoteStatus {
  state: DeskLinkState
  mode: DeskMode
  message: string
  host: string
  port: number
  identity: DeskIdentity | null
  connectedAt: number | null
  params: number
  udpClients: number
  webClients: number
  refresh: RefreshProgress | null
  retry: DeskRetryState | null
  version: string
}

export interface ClientInfo {
  /** Stable for the lifetime of the UDP endpoint, `ip:port`. */
  id: string
  ip: string
  port: number
  role: Role
  label: string
  subscribed: boolean
  meters: number[]
  since: number
  lastSeen: number
  packets: number
  writes: number
  blocked: number
}

export interface AclInfo {
  cidr: string
  role: Role
  label?: string
}

export interface PolicyInfo {
  defaultRole: Role
  acl: AclInfo[]
  overrides: { id: string; role: Role }[]
  users: { name: string; role: Role }[]
}

export interface SessionInfo {
  user: string
  role: Role
}

export type ServerMessage =
  | {
      type: 'hello'
      session: SessionInfo
      status: XRemoteStatus
      params: ParamEntry[]
      clients: ClientInfo[] | null
      policy: PolicyInfo | null
    }
  | { type: 'status'; status: XRemoteStatus }
  | { type: 'params'; params: ParamEntry[] }
  | { type: 'meters'; frames: MeterFrame[]; at: number }
  | { type: 'clients'; clients: ClientInfo[]; policy: PolicyInfo }
  | { type: 'error'; message: string }

export interface OscRequest {
  address: string
  args?: ParamArg[]
  /** When true the request is a read and returns the desk's answer. */
  query?: boolean
  timeoutMs?: number
}

export interface OscResponse {
  ok: true
  entry?: ParamEntry
}

export interface ApiError {
  error: string
}

export interface ClientPatch {
  id: string
  /** null clears an override and falls back to the ACL / default role. */
  role: Role | null
}

export interface ReconnectRequest {
  mode: DeskMode
  host?: string
  port?: number
}

export const MAX_OSC_ARGS = 16
export const MAX_STRING_LENGTH = 1024

/** Convert a decoded OSC message into the JSON-safe shape used by the UI. */
export function toParamEntry(message: OscMessage): ParamEntry | null {
  const args = toParamArgs(message)
  if (!args) return null
  return { address: message.address, args }
}

export function toParamArgs(message: OscMessage): ParamArg[] | null {
  if (message.args.length > MAX_OSC_ARGS) return null
  const types = message.types ?? message.args.map(inferType).join('')
  if (types.length !== message.args.length) return null

  const args: ParamArg[] = []
  for (let index = 0; index < message.args.length; index += 1) {
    const value = message.args[index]
    const type = types[index]

    if (type === 'i' || type === 'f') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      args.push({ type, value })
    } else if (type === 's') {
      if (typeof value !== 'string') return null
      args.push({ type, value })
    } else {
      // Blobs are only used for meters, which never reach the parameter store.
      return null
    }
  }
  return args
}

/** Validate and convert a UI/API argument list for the OSC encoder. */
export function fromParamArgs(args: ParamArg[]): {
  args: OscArgument[]
  types: string
} {
  if (args.length > MAX_OSC_ARGS) {
    throw new Error(`too many arguments (max ${MAX_OSC_ARGS})`)
  }

  let types = ''
  const values: OscArgument[] = []

  for (const arg of args) {
    if (arg.type === 'i') {
      if (typeof arg.value !== 'number' || !Number.isInteger(arg.value)) {
        throw new Error('integer argument must be a whole number')
      }
      if (arg.value < -2147483648 || arg.value > 2147483647) {
        throw new Error('integer argument is out of int32 range')
      }
      types += 'i'
      values.push(arg.value)
    } else if (arg.type === 'f') {
      if (typeof arg.value !== 'number' || !Number.isFinite(arg.value)) {
        throw new Error('float argument must be a finite number')
      }
      types += 'f'
      values.push(arg.value)
    } else if (arg.type === 's') {
      if (typeof arg.value !== 'string') {
        throw new Error('string argument must be a string')
      }
      if (arg.value.length > MAX_STRING_LENGTH) {
        throw new Error(`string argument is too long (max ${MAX_STRING_LENGTH})`)
      }
      types += 's'
      values.push(arg.value)
    } else {
      throw new Error('unsupported argument type')
    }
  }

  return { args: values, types }
}

export function entryToMessage(entry: ParamEntry): OscMessage {
  const { args, types } = fromParamArgs(entry.args)
  return { address: entry.address, args, types }
}

export function paramNumber(
  entry: ParamEntry | undefined,
  index = 0,
  fallback = 0,
): number {
  const arg = entry?.args[index]
  if (!arg || typeof arg.value !== 'number' || !Number.isFinite(arg.value)) {
    return fallback
  }
  return arg.value
}

export function paramString(
  entry: ParamEntry | undefined,
  index = 0,
  fallback = '',
): string {
  const arg = entry?.args[index]
  return typeof arg?.value === 'string' ? arg.value : fallback
}

function inferType(value: OscArgument): string {
  if (typeof value === 'string') return 's'
  if (value instanceof Uint8Array) return 'b'
  return Number.isInteger(value) ? 'i' : 'f'
}

export const APPS = ['main', 'flows', 'proxy', 'mixer', 'surfaces'] as const
export type AppId = (typeof APPS)[number]
export type AppGrant = 'none' | 'view' | 'control' | 'admin'
export type AppPermissions = Record<AppId, AppGrant>

/** Preset grants for the local roles. External assertions can override these. */
export function permissionsForRole(role: Role): AppPermissions {
  if (role === 'admin') {
    return {
      main: 'admin',
      flows: 'admin',
      proxy: 'admin',
      mixer: 'admin',
      surfaces: 'admin',
    }
  }
  if (role === 'operator') {
    return {
      main: 'view',
      flows: 'view',
      proxy: 'none',
      mixer: 'control',
      surfaces: 'control',
    }
  }
  return {
    main: 'view',
    flows: 'view',
    proxy: 'none',
    mixer: 'view',
    surfaces: 'view',
  }
}

export function canViewApp(permissions: AppPermissions, app: AppId): boolean {
  return permissions[app] !== 'none'
}

export function canAdminApp(permissions: AppPermissions, app: AppId): boolean {
  return permissions[app] === 'admin'
}
