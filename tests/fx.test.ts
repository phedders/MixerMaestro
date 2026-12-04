import assert from 'node:assert/strict'
import test from 'node:test'
import type { OscArgument } from '../packages/core/osc.ts'
import { buildGraph } from '../packages/core/graph.ts'
import { planAddresses } from '../packages/core/x32/plan.ts'
import { parseSnapshot } from '../packages/core/x32/parse.ts'

function snapshot(extra: Array<[string, OscArgument[]]>) {
  return parseSnapshot(
    new Map<string, OscArgument[]>(extra),
    { name: 'Test', model: 'X32', firmware: '4.13', port: 10023 },
    'live',
    Date.now(),
  )
}

test('FX type ids map onto the X32 effect names', () => {
  const parsed = snapshot([
    ['/fx/1/type', [39]],
    ['/fx/2/type', [4]],
    ['/fx/3/type', [21]],
    ['/fx/4/type', [22]],
    ['/fx/5/type', [26]],
    ['/fx/7/type', [4]],
  ])

  assert.equal(parsed.fx[0].type, 'Combinator')
  assert.equal(parsed.fx[1].type, 'Chamber Reverb')
  assert.equal(parsed.fx[2].type, 'Delay+Chamber')
  assert.equal(parsed.fx[3].type, 'Chorus+Chamber')
  assert.equal(parsed.fx[4].type, 'Dual Guitar Amp')
  assert.equal(parsed.fx[6].type, 'Dual DeEsser')

  const rack = buildGraph(parsed).fxRack
  assert.deepEqual(
    rack.map((slot) => [slot.id, slot.type]),
    [
      [1, 'Combinator'],
      [2, 'Chamber Reverb'],
      [3, 'Delay+Chamber'],
      [4, 'Chorus+Chamber'],
      [5, 'Dual Guitar Amp'],
      [7, 'Dual DeEsser'],
    ],
  )
})

test('the live plan uses unpadded FX addresses', () => {
  const plan = new Set(planAddresses())

  assert.ok(plan.has('/fx/1/type'))
  assert.ok(plan.has('/fx/8/type'))
  assert.equal(plan.has('/fx/01/type'), false)
})
