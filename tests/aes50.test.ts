import assert from 'node:assert/strict'
import test from 'node:test'
import type { OscArgument } from '../packages/core/osc.ts'
import { buildGraph } from '../packages/core/graph.ts'
import { parseSnapshot } from '../packages/core/x32/parse.ts'

function raw(extra: Array<[string, OscArgument[]]>) {
  return new Map<string, OscArgument[]>([
    ['/-stat/aes50/A', ['AR  222000']],
    ['/-stat/aes50/B', ['W   222200']],
    ['/-stat/aes50/state', [16]],
    ['/config/routing/IN/1-8', ['A1-8']],
    ['/config/routing/IN/9-16', ['A9-16']],
    ['/config/routing/IN/17-24', ['A17-24']],
    ['/config/routing/IN/25-32', ['A25-32']],
    ...extra,
  ])
}

function snapshot(extra: Array<[string, OscArgument[]]> = []) {
  return parseSnapshot(
    raw(extra),
    { name: 'Test', model: 'X32', firmware: '4.13', port: 10023 },
    'live',
    Date.now(),
  )
}

test('AES50 chains are decoded into devices with input ranges', () => {
  const console = snapshot().console

  assert.equal(console.aes50State, 16)
  assert.deepEqual(
    console.aes50?.map((port) => ({
      port: port.port,
      inputs: port.inputs,
      devices: port.devices.map((device) => ({
        name: device.name,
        start: device.start,
        end: device.end,
      })),
    })),
    [
      {
        port: 'A',
        inputs: 24,
        devices: [
          { name: 'S16', start: 1, end: 16 },
          { name: 'SD8', start: 17, end: 24 },
        ],
      },
      {
        port: 'B',
        inputs: 32,
        devices: [{ name: 'S32', start: 1, end: 32 }],
      },
    ],
  )
})

test('input nodes show the detected AES50 stage box', () => {
  const graph = buildGraph(
    snapshot([
      ['/config/routing/IN/9-16', ['B1-8']],
      ['/ch/01/config/source', [17]],
      ['/ch/02/config/source', [9]],
      ['/ch/03/config/source', [1]],
    ]),
  )

  const sd8 = graph.nodes.find((node) => node.id === 'in:aes50a:17')
  assert.equal(sd8?.sublabel, 'SD8 · Console input')

  const s16 = graph.nodes.find((node) => node.id === 'in:aes50a:1')
  assert.equal(s16?.sublabel, 'S16 · Console input')

  const s32 = graph.nodes.find((node) => node.id === 'in:aes50b:1')
  assert.equal(s32?.sublabel, 'S32 · Console input')
})
