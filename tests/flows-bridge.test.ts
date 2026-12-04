import assert from 'node:assert/strict'
import test from 'node:test'
import {
  attachFlowsClient,
  bridge,
  detachFlowsClient,
  flowsHealth,
  handleFlowsMessage,
  handleFlowsRequest,
  shutdownFlowsBridge,
  type ClientSocket,
} from '../apps/flows/server.ts'

function waitFor<T>(read: () => T | null, timeoutMs = 2500): Promise<T> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const value = read()
      if (value) {
        resolve(value)
        return
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('condition was not met in time'))
        return
      }
      setTimeout(tick, 25)
    }
    tick()
  })
}

test('Flows bridge is served in-process for API and WebSocket clients', async (t) => {
  const sent: string[] = []
  const client: ClientSocket = {
    readyState: 1,
    send(data) {
      sent.push(data)
    },
    close() {},
  }

  attachFlowsClient(client)
  t.after(() => {
    detachFlowsClient(client)
    shutdownFlowsBridge()
  })

  handleFlowsMessage(client, JSON.stringify({ type: 'connect', mode: 'demo' }))
  await waitFor(() => (bridge.getGraph() ? bridge.getGraph() : null))

  assert.equal(bridge.getStatus().state, 'ready')
  assert.ok(sent.some((entry) => entry.includes('"type":"status"')))
  assert.ok(sent.some((entry) => entry.includes('"type":"snapshot"')))

  const graph = await handleFlowsRequest(
    new Request('http://localhost/api/graph'),
  )
  assert.ok(graph)
  assert.equal(graph.status, 200)
  const body = (await graph.json()) as { nodes: unknown[]; edges: unknown[] }
  assert.ok(body.nodes.length > 0)
  assert.ok(body.edges.length > 0)

  const dot = await handleFlowsRequest(
    new Request('http://localhost/api/graph.dot'),
  )
  assert.ok(dot)
  assert.equal(dot.status, 200)
  assert.match(dot.headers.get('content-type') ?? '', /graphviz/)

  const health = await handleFlowsRequest(
    new Request('http://localhost/health'),
  )
  assert.ok(health)
  assert.equal((await health.json()).ok, true)
  assert.equal(flowsHealth().ok, true)
})
