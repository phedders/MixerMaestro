import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph } from '../packages/core/graph.ts'
import { demoSnapshot } from '../apps/flows/demo.ts'
import {
  applyIoConfig,
  createDefaultIoConfig,
  inputBanksFor,
  ioDoneKey,
  ioNameFor,
  ioUsage,
  isIoDone,
  normalizeIoConfig,
  setIoDone,
  unitsFor,
  INPUT_BANKS,
} from '../apps/flows/src/lib/io.ts'
import {
  buildIoReport,
  renderIoReportHtml,
} from '../apps/flows/src/lib/io-report.ts'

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

test('AES50 units follow the detected stage-box input counts', () => {
  const chain = [
    {
      port: 'A' as const,
      inputs: 24,
      devices: [
        { code: 'A', name: 'S16', inputs: 16, start: 1, end: 16 },
        { code: 'R', name: 'SD8', inputs: 8, start: 17, end: 24 },
      ],
    },
  ]

  const defs = inputBanksFor(chain)
  const aes = defs.find((bank) => bank.id === 'aes50a')
  assert.ok(aes)
  assert.equal(unitsFor(aes).length, 3)
  assert.deepEqual(
    unitsFor(aes).map((unit) => [unit.start, unit.end, unit.defaultName]),
    [
      [1, 16, 'S16'],
      [17, 24, 'SD8'],
      [25, 48, 'Spare'],
    ],
  )

  const config = createDefaultIoConfig('Stage', chain)
  assert.equal(config.inputs.aes50a.units[1].channels.length, 8)
  assert.equal(config.inputs.aes50a.units[2].channels.length, 24)

  const staticConfig = createDefaultIoConfig('Stage')
  staticConfig.inputs.aes50a.units[0].channels[0] = 'Kick'
  staticConfig.inputs.aes50a.units[1].channels[0] = 'A17'
  staticConfig.inputs.aes50a.units[2].channels[0] = 'A33'
  const normalized = normalizeIoConfig(staticConfig, chain)

  assert.equal(normalized.inputs.aes50a.units[0].channels[0], 'Kick')
  assert.equal(normalized.inputs.aes50a.units[1].channels[0], 'A17')
  assert.equal(normalized.inputs.aes50a.units[2].channels[8], 'A33')
  assert.deepEqual(
    normalized.inputs.aes50a.units.map((unit) => unit.name),
    ['S16', 'SD8', 'Spare'],
  )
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

test('patch-plan flags survive JSON normalization', () => {
  const config = normalizeIoConfig({
    name: 'Plan',
    done: {
      'input:local:1': true,
      'output:local:1': true,
      'input:local:2': false,
      ignored: 1,
    },
  })

  assert.equal(isIoDone(config, 'inputs', 'local', 1), true)
  assert.equal(isIoDone(config, 'outputs', 'local', 1), true)
  assert.equal(isIoDone(config, 'inputs', 'local', 2), false)
  assert.equal(config.done.ignored, undefined)

  const cleared = setIoDone(config, 'inputs', 'local', 1, false)
  assert.equal(cleared.done[ioDoneKey('inputs', 'local', 1)], undefined)
})

test('I/O report includes names, graph usage and implementation state', () => {
  const config = createDefaultIoConfig('Load-in plan')
  config.inputs.local.units[0].channels[0] = 'Stage Kick'
  config.outputs.local.units[0].channels[0] = 'FOH L'
  const planned = setIoDone(config, 'inputs', 'local', 1, true)
  const graph = buildGraph(demoSnapshot())
  const report = buildIoReport(planned, graph)

  const input = report.inputs.find((row) => row.key === 'input:local:1')
  assert.equal(input?.name, 'Stage Kick')
  assert.deepEqual(input?.usage, ['Kick'])
  assert.equal(input?.done, true)

  const output = report.outputs.find((row) => row.key === 'output:local:1')
  assert.equal(output?.name, 'FOH L')
  assert.deepEqual(output?.usage, ['Main L/R'])

  assert.equal(report.doneCount, 1)
  assert.ok(report.totalCount >= 2)
  const html = renderIoReportHtml(report)
  assert.match(html, /Load-in plan/)
  assert.match(html, /Stage Kick/)
  assert.match(html, /☑/)
  assert.match(html, /Generated by Mixer Maestro/)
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
