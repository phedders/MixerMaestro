import assert from 'node:assert/strict'
import test from 'node:test'
import { configAddresses } from '../apps/mixer/src/components/ChannelConfig.tsx'

test('channel config reads input, gate, dynamics and four EQ bands', () => {
  const addresses = new Set(configAddresses('channel', '/ch/05'))
  for (const address of [
    '/ch/05/preamp/trim',
    '/ch/05/preamp/hpon',
    '/ch/05/preamp/hpf',
    '/ch/05/gate/thr',
    '/ch/05/dyn/thr',
    '/ch/05/eq/1/f',
    '/ch/05/eq/4/q',
  ]) {
    assert.ok(addresses.has(address), `${address} should be queried`)
  }
  assert.ok(!addresses.has('/ch/05/eq/5/f'))
  assert.ok(!addresses.has('/ch/05/insert/on'))
})

test('aux config reads input trim and four EQ bands', () => {
  const addresses = new Set(configAddresses('aux', '/auxin/02'))
  assert.ok(addresses.has('/auxin/02/preamp/trim'))
  assert.ok(addresses.has('/auxin/02/preamp/invert'))
  assert.ok(addresses.has('/auxin/02/eq/4/q'))
  assert.ok(!addresses.has('/auxin/02/eq/5/q'))
  assert.ok(!addresses.has('/auxin/02/gate/on'))
  assert.ok(!addresses.has('/auxin/02/dyn/mode'))
  assert.ok(!addresses.has('/auxin/02/preamp/hpf'))
})

test('bus config reads six EQ bands and no preamp', () => {
  const addresses = new Set(configAddresses('bus', '/bus/03'))
  assert.ok(addresses.has('/bus/03/eq/6/q'))
  assert.ok(addresses.has('/bus/03/gate/on'))
  assert.ok(addresses.has('/bus/03/dyn/mode'))
  assert.ok(!addresses.has('/bus/03/preamp/trim'))
})
