import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { dbToLevel } from '../packages/core/level.ts'
import { MIXER_PROFILES } from '../packages/core/mixers.ts'
import { loadConfig } from '../apps/proxy/server/config.ts'
import {
  SqAdapter,
  WingAdapter,
  X32Adapter,
  createMixerAdapter,
} from '../apps/proxy/server/mixer-adapter.ts'
import { SqMidiDecoder } from '../apps/proxy/server/sq-midi.ts'

test('mixer profiles describe X32, WING and SQ families', () => {
  assert.equal(MIXER_PROFILES.x32.defaultPort, 10023)
  assert.equal(MIXER_PROFILES.wing.defaultPort, 2223)
  assert.equal(MIXER_PROFILES.sq.defaultPort, 51325)
  assert.equal(MIXER_PROFILES.wing.transport, 'osc-udp')
  assert.equal(MIXER_PROFILES.sq.transport, 'midi-tcp')
  assert.equal(MIXER_PROFILES.wing.status, 'experimental')
})

test('WING adapter translates fader, mute, pan and send values', () => {
  const adapter = new WingAdapter()
  const fader = adapter.toCanonical({
    address: '/ch/1/fdr',
    args: ['-6.0', -6],
    types: 'sf',
  })
  assert.equal(fader?.address, '/ch/01/mix/fader')
  assert.equal(fader?.types, 'f')
  assert.ok(Math.abs(Number(fader?.args[0]) - dbToLevel(-6)) < 0.0001)

  const mute = adapter.toCanonical({
    address: '/ch/1/mute',
    args: [1],
    types: 'i',
  })
  assert.deepEqual(mute, { address: '/ch/01/mix/on', args: [0], types: 'i' })

  const pan = adapter.toCanonical({
    address: '/ch/1/pan',
    args: [-50],
    types: 'f',
  })
  assert.equal(pan?.address, '/ch/01/mix/pan')
  assert.ok(Math.abs(Number(pan?.args[0]) - 0.25) < 0.0001)

  const send = adapter.toCanonical({
    address: '/ch/1/send/3/lvl',
    args: [-12],
    types: 'f',
  })
  assert.equal(send?.address, '/ch/01/mix/03/level')
  assert.ok(Math.abs(Number(send?.args[0]) - dbToLevel(-12)) < 0.0001)
})

test('WING adapter translates canonical writes back to native OSC', () => {
  const adapter = new WingAdapter()
  const fader = adapter.toNative('/ch/02/mix/fader', [0.75])
  assert.equal(fader?.address, '/ch/2/fdr')
  assert.equal(fader?.args[0], 0)

  const mute = adapter.toNative('/ch/02/mix/on', [0])
  assert.equal(mute?.address, '/ch/2/mute')
  assert.equal(mute?.args[0], 1)

  const send = adapter.toNative('/bus/04/mix/02/level', [0.5])
  assert.equal(send?.address, '/bus/4/send/MX2/lvl')

  assert.equal(adapter.toNative('/ch/02/eq/1/f', [0.5]), null)
})

test('WING refresh plan includes channel, bus, matrix and send paths', () => {
  const plan = new Set(new WingAdapter().refreshPlan())
  assert.ok(plan.has('/ch/1/fdr'))
  assert.ok(plan.has('/ch/40/send/16/lvl'))
  assert.ok(plan.has('/bus/16/send/MX8/on'))
  assert.ok(plan.has('/dca/16/mute'))
  assert.ok(plan.has('/main/2/name'))
})

test('X32 adapter stays pass-through and factory selects profiles', () => {
  const x32 = createMixerAdapter('x32')
  assert.ok(x32 instanceof X32Adapter)
  assert.deepEqual(
    x32.toCanonical({ address: '/ch/01/mix/fader', args: [0.5], types: 'f' }),
    { address: '/ch/01/mix/fader', args: [0.5], types: 'f' },
  )
  assert.ok(createMixerAdapter('wing') instanceof WingAdapter)
})

test('SQ adapter maps channel level, mute, pan and DCA to NRPN', () => {
  const adapter = new SqAdapter()
  const native = adapter.toNative('/ch/01/mix/fader', [0.75])
  assert.equal(native?.address, '/nrpn/64/0')
  assert.ok(Number(native?.args[0]) > 15000)

  const level = adapter.toCanonical({
    address: '/nrpn/64/0',
    args: [Number(native?.args[0])],
    types: 'i',
  })
  assert.equal(level?.address, '/ch/01/mix/fader')
  assert.ok(Math.abs(Number(level?.args[0]) - 0.75) < 0.01)

  assert.deepEqual(adapter.toCanonical({ address: '/nrpn/0/0', args: [1], types: 'i' }), {
    address: '/ch/01/mix/on',
    args: [0],
    types: 'i',
  })

  const pan = adapter.toNative('/ch/01/mix/pan', [0.25])
  assert.equal(pan?.address, '/nrpn/80/0')
  assert.equal(pan?.args[0], 4096)

  const dca = adapter.toNative('/dca/2/fader', [0.75])
  assert.equal(dca?.address, '/nrpn/79/33')
  assert.equal(createMixerAdapter('sq') instanceof SqAdapter, true)
})

test('SQ NRPN decoder extracts 14-bit level values', () => {
  const events = new SqMidiDecoder().push(
    new Uint8Array([
      0xb0, 99, 0x40,
      0xb0, 98, 0x00,
      0xb0, 6, 0x76,
      0xb0, 38, 0x5c,
    ]),
  )
  assert.equal(events.at(-1)?.msb, 0x40)
  assert.equal(events.at(-1)?.lsb, 0)
  assert.equal(events.at(-1)?.value, (0x76 << 7) | 0x5c)
})

test('config defaults desk port from the selected mixer family', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mixer-family-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'mixer-maestro.config.json')
  writeFileSync(
    file,
    JSON.stringify({
      mixer: 'wing',
      desk: '192.168.1.50',
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
    }),
  )
  const loaded = loadConfig(file)
  assert.equal(loaded.config.mixer, 'wing')
  assert.equal(loaded.config.deskPort, 2223)

  writeFileSync(
    file,
    JSON.stringify({
      mixer: 'sq',
      desk: '192.168.1.60',
      sessionSecret: 'a-sufficiently-long-test-secret',
      users: [{ name: 'admin', role: 'admin', token: 'admin-token-123' }],
    }),
  )
  const sq = loadConfig(file)
  assert.equal(sq.config.deskPort, 51325)
})
