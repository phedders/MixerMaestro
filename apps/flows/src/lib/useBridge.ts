import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BridgeStatus,
  ClientMessage,
  FlowGraph,
  ServerMessage,
} from '../../../../packages/core/types.ts'
import { clearMeterFrame, setMeterFrame } from './meterStore.ts'
import { FLOWS_BASE } from './base.ts'
import { clearActivity, setActivity } from './activityStore.ts'

interface Progress {
  done: number
  total: number
}

export function useBridge() {
  const [status, setStatus] = useState<BridgeStatus>({
    state: 'idle',
    mode: 'demo',
    message: 'Connecting to the bridge…',
  })
  const [graph, setGraph] = useState<FlowGraph | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connectionId, setConnectionId] = useState(0)
  const socketRef = useRef<WebSocket | null>(null)

  const send = useCallback((message: ClientMessage) => {
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message))
    } else {
      setError('The bridge is not connected. Is the server running?')
    }
  }, [])

  useEffect(() => {
    let closed = false
    let retry: number | undefined

    const open = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
      const socket = new WebSocket(`${protocol}://${window.location.host}${FLOWS_BASE}/ws`)
      socketRef.current = socket

      socket.onopen = () => {
        if (socketRef.current !== socket) return
        setError(null)
        setConnectionId((value) => value + 1)
      }

      socket.onmessage = (event) => {
        if (socketRef.current !== socket) return
        let message: ServerMessage
        try {
          message = JSON.parse(String(event.data)) as ServerMessage
        } catch {
          return
        }

        if (message.type === 'status') {
          setStatus(message.status)
          if (message.status.state === 'ready') setProgress(null)
          if (message.status.state !== 'error') setError(null)
          if (
            message.status.mode !== 'live' ||
            message.status.state !== 'ready'
          ) {
            clearMeterFrame()
            clearActivity()
          }
        } else if (message.type === 'meter') {
          setMeterFrame(message.frame)
        } else if (message.type === 'activity') {
          setActivity(message.nodes)
        } else if (message.type === 'progress') {
          setProgress({ done: message.done, total: message.total })
        } else if (message.type === 'snapshot') {
          setGraph(message.graph)
          setProgress(null)
          if (message.graph.source !== 'live') {
            clearMeterFrame()
            clearActivity()
          }
        } else if (message.type === 'clear') {
          setGraph(null)
          setProgress(null)
          clearMeterFrame()
          clearActivity()
        } else if (message.type === 'error') {
          setError(message.message)
        }
      }

      socket.onerror = () => {
        setError('Could not reach the bridge. Run "npm run dev" or start the server.')
      }

      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null
        clearMeterFrame()
        clearActivity()
        if (!closed) retry = window.setTimeout(open, 1500)
      }
    }

    open()

    return () => {
      closed = true
      if (retry) window.clearTimeout(retry)
      socketRef.current?.close()
    }
  }, [])

  return { status, graph, progress, error, send, connectionId }
}
