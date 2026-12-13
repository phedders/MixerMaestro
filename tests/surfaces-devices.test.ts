import assert from 'node:assert/strict'
import test from 'node:test'
import type { ParamArg, ParamEntry } from '../packages/core/xremote.ts'
import {
  SURFACE_PROFILES,
  profileFor,
  type SurfaceModeConfig,
  type SurfaceModel,
} from '../packages/core/surfaces.ts'
import {
  SurfaceEngine,
  type SurfaceConsole,
} from '../apps/surfaces/server/engine.ts'
import { SurfaceLayout } from '../apps/surfaces/server/layout.ts'
import { GenericMidiDecoder } from '../apps/surfaces/server/generic-midi.ts'
import { McuDecoder } from '../apps/surfaces/server/mcu.ts'
import {
  createVirtualMidiPair,
  type VirtualMidiEndpoint,
} from '../apps/surfaces/server/transport.ts'

class MemoryConsole implements SurfaceConsole {
  private readonly params = new Map<string, ParamArg[]>()
  private readonly handlers = new Set<(entry: ParamEntry) => void>()
  readonly writes: { address: string; args: ParamArg[] }[] = []

  set(address: string, args: ParamArg[]): void {
    this.params.set(address, args)
    for (const handler of this.handlers) handler({ address, args })
  }

  get(address: string): ParamArg[] | undefined {
    return this.params.get(address)
  }

  write(address: string, args: ParamArg[]): void {
    this.writes.push({ address, args })
  }

  subscribe(handler: (entry: ParamEntry) => void): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }
}

function modeFor(unitId: string): SurfaceModeConfig {
  return {
    id: 'test',
    name: 'Test',
    groups: {
      channels: {
        id: 'channels',
        units: [unitId],
        layer: 'channels',
        offset: 0,
        stride: 8,
      },
    },
    units: { [unitId]: { group: 'channels' } },
    bindings: {},
  }
}

async function setup(
  model: SurfaceModel,
  protocol?: 'mcu' | 'hui' | 'generic-midi',
) {
  const unit = {
    id: 'unit',
    model,
    label: model,
    transport: 'virtual' as const,
    ...(protocol ? { protocol } : {}),
  }
  const console = new MemoryConsole()
  for (let channel = 1; channel <= 8; channel += 1) {
    const base = `/ch/${String(channel).padStart(2, '0')}`
    console.set(`${base}/mix/fader`, [{ type: 'f', value: 0.5 }])
    console.set(`${base}/mix/on`, [{ type: 'i', value: 1 }])
    console.set(`${base}/config/name`, [{ type: 's', value: `CH ${channel}` }])
    console.set(`${base}/config/color`, [{ type: 'i', value: channel % 8 }])
  }

  const { host, device } = createVirtualMidiPair(unit.id)
  await host.open()
  await device.open()
  const output: Uint8Array[] = []
  device.onMessage((data) => output.push(data))
  const profiles = { [unit.id]: profileFor(model) }
  const layout = new SurfaceLayout(modeFor(unit.id), profiles)
  const engine = new SurfaceEngine({
    layout,
    links: [{ unit, endpoint: host }],
    console,
  })
  await engine.start()

  return { engine, console, device, output }
}

test('device profiles cover Behringer, Mackie and generic MIDI surfaces', () => {
  const expected: SurfaceModel[] = [
    'bcf2000',
    'bcr2000',
    'mcu',
    'hui',
    'generic-midi',
    'smc-mixer',
  ]
  for (const model of expected) {
    assert.ok(SURFACE_PROFILES[model], `${model} profile missing`)
  }

  assert.equal(profileFor('bcf2000').protocol, 'mcu')
  assert.equal(profileFor('bcf2000').faders, 8)
  assert.equal(profileFor('bcf2000').scribbles, false)

  assert.equal(profileFor('bcr2000').faders, 0)
  assert.equal(profileFor('bcr2000').encoderFaders, true)

  assert.equal(profileFor('hui').protocol, 'hui')
  assert.equal(profileFor('generic-midi').protocol, 'generic-midi')

  assert.equal(profileFor('smc-mixer').protocol, 'mcu')
  assert.equal(profileFor('smc-mixer').faders, 8)
  assert.equal(profileFor('smc-mixer').encoderRelative, 'signbit')
  assert.equal(profileFor('smc-mixer').motorFaders, false)
  assert.equal(profileFor('smc-mixer').scribbles, false)
})

test('generic MIDI decoder maps CC faders, V-pots and MCU-style notes', () => {
  const decoder = new GenericMidiDecoder()
  const events = decoder.push(
    new Uint8Array([
      0xb0, 7, 64,
      0xb1, 7, 127,
      0xb0, 16, 1,
      0xb0, 16, 65,
      0x90, 16, 127,
      0x90, 92, 127,
    ]),
  )

  assert.deepEqual(events[0], { type: 'fader', index: 0, value: 64 / 127, raw: 64 })
  assert.deepEqual(events[1], { type: 'fader', index: 1, value: 1, raw: 127 })
  assert.deepEqual(events[2], { type: 'encoder', index: 0, delta: 1, raw: 1 })
  assert.deepEqual(events[3], { type: 'encoder', index: 0, delta: -63, raw: 65 })
  assert.equal(events[4]?.type, 'button')
  assert.equal(events[4]?.control, 'mute')
  assert.equal(events[5]?.type, 'button')
  assert.equal(events[5]?.control, 'transport-forward')
})

test('BCR2000 encoders move channel faders and no motor faders are sent', async (t) => {
  const harness = await setup('bcr2000')
  t.after(() => harness.engine.stop())

  assert.ok(!harness.output.some((bytes) => (bytes[0] & 0xf0) === 0xe0))

  harness.device.inject(new Uint8Array([0xb0, 16, 10]))
  const fader = harness.console.writes.find(
    (write) => write.address === '/ch/01/mix/fader',
  )
  assert.ok(fader)
  assert.ok(Number(fader.args[0].value) > 0.5)
})

test('SMC-Mixer faders and sign-bit encoders work without motor feedback', async (t) => {
  const harness = await setup('smc-mixer')
  t.after(() => harness.engine.stop())

  assert.ok(!harness.output.some((bytes) => (bytes[0] & 0xf0) === 0xe0))

  // A far jump is ignored until the fader catches the current value.
  harness.device.inject(new Uint8Array([0xe0, 0x7f, 0x5f]))
  assert.equal(harness.console.writes.length, 0)

  // Catch the current 0.5 value, then the fader follows.
  harness.device.inject(new Uint8Array([0xe0, 0x7f, 0x3f]))
  harness.device.inject(new Uint8Array([0xe0, 0x7f, 0x5f]))
  const raised = harness.console.writes.at(-1)
  assert.equal(raised?.address, '/ch/01/mix/fader')
  assert.ok(Math.abs(Number(raised?.args[0].value) - 0.75) < 0.01)
})

test('mute LEDs light only while the strip is muted', async (t) => {
  const harness = await setup('xtouch')
  t.after(() => harness.engine.stop())

  const led = (note: number) =>
    harness.output
      .filter((bytes) => bytes[0] === 0x90 && bytes[1] === note)
      .map((bytes) => bytes[2])

  // Every channel starts unmuted, so every mute LED is off.
  assert.deepEqual(led(16), [0x00])

  harness.console.set('/ch/02/mix/on', [{ type: 'i', value: 0 }])
  assert.equal(led(17).at(-1), 0x7f)

  harness.console.set('/ch/02/mix/on', [{ type: 'i', value: 1 }])
  assert.equal(led(17).at(-1), 0x00)
})

test('motor faders are re-asserted when a touch is released', async (t) => {
  const harness = await setup('xtouch')
  t.after(() => harness.engine.stop())

  const faders = () =>
    harness.output.filter((bytes) => (bytes[0] & 0xf0) === 0xe0)
  // Startup sends the current positions once.
  assert.equal(faders().length, 8)

  harness.device.inject(new Uint8Array([0x90, 0x68, 0x7f]))
  harness.device.inject(new Uint8Array([0x90, 0x68, 0x00]))

  // Releasing the fader re-sends the position even though it did not change,
  // so a motor that missed a frame cannot snap back to an old position.
  const after = faders()
  assert.equal(after.length, 9)
  assert.equal(after.at(-1)?.[0], 0xe0)
})

test('BCF2000 and HUI accept core MCU channel controls', async (t) => {
  const bcf = await setup('bcf2000')
  t.after(() => bcf.engine.stop())
  assert.ok(!bcf.output.some((bytes) => bytes[0] === 0xf0))

  const hui = await setup('hui')
  t.after(() => hui.engine.stop())
  hui.device.inject(new Uint8Array([0x90, 16, 0x7f]))
  const mute = hui.console.writes.find(
    (write) => write.address === '/ch/01/mix/on',
  )
  assert.deepEqual(mute?.args, [{ type: 'i', value: 0 }])
})

test('generic MIDI engine writes faders and sends CC feedback', async (t) => {
  const harness = await setup('generic-midi')
  t.after(() => harness.engine.stop())

  harness.device.inject(new Uint8Array([0xb0, 7, 100]))
  const fader = harness.console.writes.find(
    (write) => write.address === '/ch/01/mix/fader',
  )
  assert.ok(fader)
  assert.ok(Math.abs(Number(fader.args[0].value) - 100 / 127) < 0.001)
  assert.ok(
    harness.output.some(
      (bytes) => bytes[0] === 0xb0 && bytes[1] === 7,
    ),
  )
})

test('unit protocol override supports BCF2000 in generic MIDI mode', async (t) => {
  const harness = await setup('bcf2000', 'generic-midi')
  t.after(() => harness.engine.stop())

  harness.device.inject(new Uint8Array([0xb0, 7, 96]))
  const fader = harness.console.writes.find(
    (write) => write.address === '/ch/01/mix/fader',
  )
  assert.ok(fader)
  assert.ok(Math.abs(Number(fader.args[0].value) - 96 / 127) < 0.001)
  assert.ok(
    harness.output.some(
      (bytes) => bytes[0] === 0xb0 && bytes[1] === 7,
    ),
  )
})

test('MCU decoder remains the HUI-compatible channel codec', () => {
  const decoder = new McuDecoder()
  const events = decoder.push(new Uint8Array([0xe0, 0, 0x40]))
  assert.equal(events[0]?.type, 'fader')
})
