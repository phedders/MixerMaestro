import assert from 'node:assert/strict'
import test from 'node:test'
import type { ParamEntry } from '../packages/core/xremote.ts'
import type { ParamMap } from '../apps/mixer/src/params.ts'
import { resolveSpill } from '../apps/mixer/src/spill.ts'

function param(address: string, value: number | string): ParamEntry {
  return {
    address,
    args: [{ type: typeof value === 'number' ? 'f' : 's', value }],
  }
}

function params(entries: ParamEntry[]): ParamMap {
  return new Map(entries.map((entry) => [entry.address, entry]))
}

test('DCA spill selects channel membership bits', () => {
  const map = params([
    param('/ch/01/grp/dca', 0b00000101),
    param('/ch/02/grp/dca', 0b00000010),
    param('/ch/03/grp/dca', 0b00000001),
    param('/dca/1/config/name', 'Drums'),
  ])
  const spill = resolveSpill('dca', 1, map)

  assert.equal(spill.tab, 'channels')
  assert.deepEqual([...spill.channelIds], [1, 3])
  assert.deepEqual([...spill.auxIds], [])
  assert.match(spill.title, /Drums/)
})

test('bus spill follows sends > -infinity only', () => {
  const map = params([
    param('/bus/03/config/name', 'Vox'),
    param('/ch/01/mix/on', 1),
    param('/ch/01/mix/03/on', 1),
    param('/ch/01/mix/03/level', 0.5),
    param('/ch/02/mix/on', 1),
    param('/ch/02/mix/03/on', 1),
    param('/ch/02/mix/03/level', 0),
    param('/ch/03/mix/on', 0),
    param('/ch/03/mix/03/on', 1),
    param('/ch/03/mix/03/level', 0.5),
    param('/ch/04/mix/on', 1),
    param('/ch/04/mix/03/on', 0),
    param('/ch/04/mix/03/level', 0.5),
    param('/auxin/01/mix/on', 1),
    param('/auxin/01/mix/03/on', 1),
    param('/auxin/01/mix/03/level', 0.4),
  ])
  const spill = resolveSpill('bus', 3, map)

  assert.equal(spill.tab, 'channels')
  assert.deepEqual([...spill.channelIds], [1])
  assert.deepEqual([...spill.auxIds], [1])
  assert.match(spill.title, /Vox/)
})

test('matrix spill selects buses routed through enabled sends', () => {
  const map = params([
    param('/mtx/02/config/name', 'Broadcast'),
    param('/bus/01/mix/on', 1),
    param('/bus/01/mix/02/on', 1),
    param('/bus/01/mix/02/level', 0.5),
    param('/bus/02/mix/on', 1),
    param('/bus/02/mix/02/on', 0),
    param('/bus/02/mix/02/level', 0.5),
    param('/bus/03/mix/on', 1),
    param('/bus/03/mix/02/on', 1),
    param('/bus/03/mix/02/level', 0),
    param('/bus/04/mix/on', 0),
    param('/bus/04/mix/02/on', 1),
    param('/bus/04/mix/02/level', 0.5),
  ])
  const spill = resolveSpill('matrix', 2, map)

  assert.equal(spill.tab, 'buses')
  assert.deepEqual([...spill.busIds], [1])
  assert.match(spill.title, /Broadcast/)
})
