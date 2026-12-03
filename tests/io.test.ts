import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import {
  applyIoConfig,
  createDefaultIoConfig,
  ioNameFor,
  ioUsage,
  normalizeIoConfig,
  unitsFor,
  INPUT_BANKS,
} from '../apps/flows/src/lib/io.ts'

test('default sheet covers every input and output bank', () => {
  const config = createDefaultIoConfig('Test sheet')
  const aes = INPUT_BANKS.find((bank) => bank.id === 'aes50a')

  assert.ok(aes)
  assert.equal(unitsFor(aes).length, 3)
  assert.equal(config.inputs.aes50a.units.length, 3)
  assert.equal(config.inputs.aes50a.units[0].channels.length, 16)
  assert.equal(config.outputs.local.units[0].channels.length, 16)
  assert.equal(config.outputs.aes.units[0].channels.length, 2)
  assert.equal(config.inputs.aux.units[0].channels.length, 8)
})

test('partial and flat files normalize without losing defaults', () => {
  const config = normalizeIoConfig({
    name: 'House',
    inputs: {
      local: { name: 'Console', channels: ['Kick', 'Snare'] },
      aes50a: { units: [{ name: 'SL S16', channels: ['A 1', 'A 2'] }] },
    },
    outputs: {
      local: { units: [{ name: 'FOH', channels: ['FOH L'] }] },
    },
    nonsense: true,
  })

  assert.equal(config.name, 'House')
  assert.equal(config.inputs.local.name, 'Console')
  assert.equal(config.inputs.local.units[0].channels[0], 'Kick')
  assert.equal(config.inputs.local.units[0].channels[2], '')
  assert.equal(config.inputs.local.units[1].channels.length, 16)
  assert.equal(config.inputs.aes50a.units[0].name, 'SL S16')
  assert.equal(config.inputs.aes50a.units[0].channels[1], 'A 2')
  assert.equal(config.outputs.local.units[0].channels[0], 'FOH L')
  assert.equal(config.outputs.aes.units[0].channels.length, 2)
})

test('names are applied to physical input and output nodes', () => {
  const config = createDefaultIoConfig('Stage')
  config.inputs.local.units[0].channels[0] = 'Stage Kick'
  config.outputs.local.units[0].channels[0] = 'FOH L'

  const graph = buildGraph(demoSnapshot())
  const named = applyIoConfig(graph, config)
  const input = named.nodes.find((node) => node.id === 'in:local:1')
  const output = named.nodes.find((node) => node.id === 'out:1')

  assert.equal(input?.label, 'Stage Kick')
  assert.equal(input?.sublabel, 'Local 1')
  assert.equal(output?.label, 'FOH L')
  assert.equal(output?.sublabel, 'Out 01 · Main L')

  assert.deepEqual(ioNameFor(config, 'inputs', 'aes50a', 5), {
    name: '',
    unit: 'AES50 A 1-16',
  })
  assert.equal(ioNameFor(config, 'inputs', 'nope', 1), null)
})

test('usage links an I/O key to the strips that use it', () => {
  const graph = buildGraph(demoSnapshot())
  const usage = ioUsage(graph)

  assert.deepEqual(usage.get('input:local:1'), ['Kick'])
  assert.deepEqual(usage.get('output:local:1'), ['Main L/R'])
})

test('unnamed channels keep their physical graph labels', () => {
  const graph = buildGraph(demoSnapshot())
  const named = applyIoConfig(graph, createDefaultIoConfig())
  assert.equal(
    named.nodes.find((node) => node.id === 'in:local:1')?.label,
    'Local 1',
  )
  assert.equal(named, graph)
})
