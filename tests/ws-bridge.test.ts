import assert from 'node:assert/strict'
import test from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { WsBridgeEndpoint } from '../apps/surfaces/server/ws-bridge.ts'

function waitFor<T>(read: () => T | null, timeoutMs = 2000): Promise<T> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const value = read()
      if (value !== null) {
        resolve(value)
        return
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('condition not met'))
        return
      }
      setTimeout(tick, 20)
    }
    tick()
  })
}

test('ws-bridge forwards raw MIDI events and raw feedback commands', async (t) => {
  const wss = new WebSocketServer({ port: 0 })
  await new Promise<void>((resolve) => wss.once('listening', resolve))
  const port = (wss.address() as { port: number }).port
  let requestUrl = ''
  let socket: WebSocket | null = null
  const commands: unknown[] = []

  wss.on('connection', (ws, req) => {
    socket = ws
    requestUrl = req.url ?? ''
    ws.send(
      JSON.stringify({
        type: 'midi',
        events: [
          { type: 'noteOn', raw: [0x90, 16, 0x7f] },
          { type: 'chord', chord: ['note:1:16'] },
          { type: 'noteOff', raw: [0x80, 16, 0] },
        ],
      }),
    )
    ws.on('message', (data) => commands.push(JSON.parse(String(data))))
  })

  const endpoint = new WsBridgeEndpoint({
    id: 'smc',
    url: `ws://127.0.0.1:${port}`,
    device: 'smc-mixer',
    token: 'secret',
  })
  const received: number[][] = []
  endpoint.onMessage((data) => received.push([...data]))
  await endpoint.open()
  t.after(() => {
    endpoint.close()
    wss.close()
  })

  assert.equal(endpoint.isOpen(), true)
  assert.match(requestUrl, /\/ws\/smc-mixer\?token=secret$/)
  await waitFor(() => (received.length >= 2 ? received : null))
  assert.deepEqual(received, [
    [0x90, 16, 0x7f],
    [0x80, 16, 0],
  ])

  endpoint.send(new Uint8Array([0x90, 16, 0x7f]))
  await waitFor(() => (commands.length >= 1 ? commands : null))
  assert.deepEqual(commands[0], {
    type: 'command',
    command: 'raw',
    bytes: [0x90, 16, 0x7f],
  })
  assert.ok(socket)
})
