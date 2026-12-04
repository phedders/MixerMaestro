import type {
  ClientInfo,
  ClientPatch,
  OscRequest,
  OscResponse,
  ParamArg,
  ParamEntry,
  PolicyInfo,
  ReconnectRequest,
  Role,
  SessionInfo,
  XRemoteStatus,
} from '../../../packages/core/xremote.ts'

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }

  const response = await fetch(`/proxy/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers,
  })

  let body: unknown = null
  const type = response.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    try {
      body = await response.json()
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : `${response.status} ${response.statusText}`
    throw new ApiError(message, response.status)
  }

  return body as T
}

export const api = {
  session: () => request<SessionInfo>('/session'),

  login: (token: string) =>
    request<SessionInfo>('/session', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  assertion: (token: string) =>
    request<SessionInfo>('/session/assertion', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  logout: () => request<{ ok: true }>('/session', { method: 'DELETE' }),

  status: () =>
    request<{ status: XRemoteStatus; session: SessionInfo }>('/status'),

  params: (prefix = '') =>
    request<{ params: ParamEntry[] }>(
      `/params${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`,
    ),

  osc: (requestBody: OscRequest) =>
    request<OscResponse>('/osc', {
      method: 'POST',
      body: JSON.stringify(requestBody),
    }),

  refresh: () =>
    request<{ started: boolean; message: string }>('/refresh', {
      method: 'POST',
    }),

  clients: () =>
    request<{ clients: ClientInfo[]; policy: PolicyInfo }>('/clients'),

  setClientRole: (patch: ClientPatch) =>
    request<{ ok: true; client: ClientInfo }>('/clients', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  forgetClient: (id: string) =>
    request<{ ok: true }>(`/clients?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  reconnect: (body: ReconnectRequest) =>
    request<{ ok: true; status: XRemoteStatus }>('/reconnect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  scan: () =>
    request<{
      consoles: {
        host: string
        name: string
        model: string
        firmware: string
      }[]
      networks: string[]
    }>('/scan', { method: 'POST' }),
}

export const OSC = {
  f: (value: number): ParamArg => ({ type: 'f', value }),
  i: (value: number): ParamArg => ({ type: 'i', value }),
  s: (value: string): ParamArg => ({ type: 's', value }),
}

export function roleLabel(role: Role): string {
  if (role === 'admin') return 'Full control'
  if (role === 'operator') return 'Live control'
  return 'View only'
}
