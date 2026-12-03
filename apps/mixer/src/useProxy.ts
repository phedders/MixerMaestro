import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ClientInfo,
  ParamArg,
  ParamEntry,
  PolicyInfo,
  Role,
  ServerMessage,
  SessionInfo,
  XRemoteStatus,
} from '../../../packages/core/xremote.ts'
import { api } from './api.ts'
import type { ParamMap } from './params.ts'

interface StreamState {
  params: ParamMap
  meters: Record<number, number[]>
  status: XRemoteStatus | null
  clients: ClientInfo[]
  policy: PolicyInfo | null
  role: Role
  connected: boolean
  error: string | null
}

export function useProxy(
  session: SessionInfo | null,
  onAuthLost: () => void,
): StreamState & {
  applyParam(address: string, args: ParamArg[]): void
  clearError(): void
} {
  const [params, setParams] = useState<ParamMap>(() => new Map())
  const [meters, setMeters] = useState<Record<number, number[]>>({})
  const [status, setStatus] = useState<XRemoteStatus | null>(null)
  const [clients, setClients] = useState<ClientInfo[]>([])
  const [policy, setPolicy] = useState<PolicyInfo | null>(null)
  const [role, setRole] = useState<Role>(session?.role ?? 'viewer')
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const authLost = useRef(onAuthLost)

  useEffect(() => {
    authLost.current = onAuthLost
  }, [onAuthLost])

  useEffect(() => {
    if (!session) return

    let stopped = false
    let socket: WebSocket | null = null
    let retry: number | undefined
    let attempt = 0

    const clearErrorTimer = () => {
      if (retry !== undefined) {
        window.clearTimeout(retry)
        retry = undefined
      }
    }

    const open = () => {
      if (stopped) return
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${protocol}://${window.location.host}/proxy/ws`)

      socket.onopen = () => {
        attempt = 0
      }

      socket.onmessage = (event) => {
        if (stopped) return
        let message: ServerMessage
        try {
          message = JSON.parse(String(event.data)) as ServerMessage
        } catch {
          return
        }

        if (message.type === 'hello') {
          const next = new Map<string, ParamEntry>()
          for (const entry of message.params) next.set(entry.address, entry)
          setParams(next)
          setStatus(message.status)
          setRole(message.session.role)
          setClients(message.clients ?? [])
          setPolicy(message.policy ?? null)
          setConnected(true)
          setError(null)
          return
        }

        if (message.type === 'status') {
          setStatus(message.status)
          return
        }

        if (message.type === 'params') {
          setParams((previous) => {
            const next = new Map(previous)
            for (const entry of message.params) next.set(entry.address, entry)
            return next
          })
          return
        }

        if (message.type === 'meters') {
          setMeters((previous) => {
            const next = { ...previous }
            for (const frame of message.frames) next[frame.bank] = frame.values
            return next
          })
          return
        }

        if (message.type === 'clients') {
          setClients(message.clients)
          setPolicy(message.policy)
          return
        }

        if (message.type === 'error') {
          setError(message.message)
        }
      }

      socket.onerror = () => {
        if (!stopped) setConnected(false)
      }

      socket.onclose = () => {
        if (stopped) return
        setConnected(false)
        void api.session().catch((problem) => {
          if (problem?.status === 401) {
            stopped = true
            authLost.current()
          }
        })
        attempt += 1
        const delay = Math.min(10_000, 700 * 2 ** Math.min(attempt, 4))
        retry = window.setTimeout(open, delay)
      }
    }

    open()

    return () => {
      stopped = true
      clearErrorTimer()
      socket?.close()
    }
  }, [session])

  const applyParam = useCallback((address: string, args: ParamArg[]) => {
    setParams((previous) => {
      const next = new Map(previous)
      next.set(address, { address, args })
      return next
    })
  }, [])

  const clearError = useCallback(() => setError(null), [])

  return {
    params,
    meters,
    status,
    clients,
    policy,
    role,
    connected,
    error,
    applyParam,
    clearError,
  }
}
