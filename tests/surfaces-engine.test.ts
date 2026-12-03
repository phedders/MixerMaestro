import assert from 'node:assert/strict'
import test from 'node:test'
import type { ParamArg, ParamEntry } from '../packages/core/xremote.ts'
import {
  EXAMPLE_MODES,
  EXAMPLE_UNITS,
  profilesForUnits,
} from '../apps/surfaces/server/defaults.ts'
import {
  SurfaceEngine,
  type SurfaceConsole,
} from '../apps/surfaces/server/engine.ts'
import { SurfaceLayout } from '../apps/surfaces/server/layout.ts'
import { McuDecoder, encodeMcuFader } from '../apps/surfaces/server/mcu.ts'
import {
  createVirtualMidiPair,
  type VirtualMidiEndpoint,
} from '../apps/surfaces/server/transport.ts'

const profiles = profilesForUnits(EXAMPLE_UNITS)

class MemoryConsole implements SurfaceConsole {
  private readonly params = new Map<string, ParamArg[]>()
  private readonly handlers = new Set<(entry: ParamEntry) => void>()
  readonly writes: { address: string; args: ParamArg[] }[] = []

  set(address: string, args: ParamArg[], emit = true): void {
    this.params.set(address, args)
    if (!emit) return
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

  clearWrites(): void {
    this.writes.length = 0
  }
}

interface DeviceHarness {
  endpoint: VirtualMidiEndpoint
  device: VirtualMidiEndpoint
  events: ReturnType<McuDecoder['push']>
  decoder: McuDecoder
}

async function setup() {
  const console = new MemoryConsole()
  for (let channel = 1; channel <= 32; channel += 1) {
    const base = `/ch/${channel.toString().padStart(2, '0')}`
    console.set(`${base}/mix/fader`, [{ type: 'f', value: 0.5 }], false)
    console.set(`${base}/mix/on`, [{ type: 'i', value: 1 }], false)
    console.set(`${base}/config/name`, [{ type: 's', value: `CH ${channel}` }], false)
    console.set(`${base}/config/color`, [{ type: 'i', value: channel % 8 }], false)
  }
  for (let dca = 1; dca <= 8; dca += 1) {
    console.set(`/dca/${dca}/fader`, [{ type: 'f', value: 0.75 }], false)
    console.set(`/dca/${dca}/on`, [{ type: 'i', value: 1 }], false)
    console.set(`/dca/${dca}/config/name`, [{ type: 's', value: `DCA ${dca}` }], false)
    console.set(`/dca/${dca}/config/color`, [{ type: 'i', value: dca % 8 }], false)
  }
  console.set('/main/st/mix/fader', [{ type: 'f', value: 0.75 }], false)
  console.set('/main/st/mix/on', [{ type: 'i', value: 1 }], false)
  console.set('/main/st/config/name', [{ type: 's', value: 'MAIN LR' }], false)

  const devices = new Map<string, DeviceHarness>()
  const links = []
  for (const unit of EXAMPLE_UNITS) {
    const { host, device } = createVirtualMidiPair(unit.id)
    await host.open()
    await device.open()
    const decoder = new McuDecoder()
    const events: ReturnType<McuDecoder['push']> = []
    device.onMessage((data) => {
      events.push(...decoder.push(data))
    })
    devices.set(unit.id, { endpoint: host, device, events, decoder })
    links.push({ unit, endpoint: host })
  }

  const mode = EXAMPLE_MODES.find((candidate) => candidate.id === '16ch-dca')
  assert.ok(mode)
  const layout = new SurfaceLayout(mode, profiles)
  let modeRequest: string | null = null
  let selected: unknown = null
  const engine = new SurfaceEngine({
    layout,
    links,
    console,
    onModeRequest: (id) => {
      modeRequest = id
    },
    onSelect: (target) => {
      selected = target
    },
  })
  await engine.start()

  return {
    console,
    devices,
    layout,
    engine,
    modeRequest: () => modeRequest,
    selected: () => selected,
  }
}

function faderEvents(events: DeviceHarness['events']): number[] {
  return events
    .filter((event) => event.type === 'fader')
    .map((event) => event.raw)
}

function scribbleTexts(events: DeviceHarness['events']): string[] {
  return events
    .filter((event) => event.type === 'sysex')
    .filter(
      (event) =>
        event.type === 'sysex' &&
        event.bytes[5] === 0x12 &&
        event.bytes.length >= 15,
    )
    .map((event) => {
      if (event.type !== 'sysex') return ''
      return String.fromCharCode(...event.bytes.slice(7, 14))
    })
}

test('drives extender faders, scribbles and the full master fader', async (t) => {
  const harness = await setup()
  t.after(() => harness.engine.stop())

  const ext1 = harness.devices.get('ext-1')
  const ext2 = harness.devices.get('ext-2')
  const xtouch = harness.devices.get('xtouch')
  assert.ok(ext1 && ext2 && xtouch)

  const extFaders = faderEvents(ext1.events)
  assert.equal(extFaders.length, 8)
  assert.ok(extFaders.every((raw) => Math.abs(raw - Math.round(0.5 * 16383)) <= 1))

  assert.deepEqual(scribbleTexts(ext1.events).slice(0, 2), ['CH 1   ', 'CH 2   '])

  const xtouchFaders = faderEvents(xtouch.events)
  assert.equal(xtouchFaders.length, 9)
  assert.ok(
    xtouchFaders
      .slice(0, 8)
      .every((raw) => Math.abs(raw - Math.round(0.75 * 16383)) <= 1),
  )
  // Master fader is the ninth pitch-bend channel.
  assert.ok(Math.abs(xtouchFaders[8] - Math.round(0.75 * 16383)) <= 1)
})

test('surface moves write the correct X32 parameters', async (t) => {
  const harness = await setup()
  t.after(() => harness.engine.stop())
  const ext1 = harness.devices.get('ext-1')
  assert.ok(ext1)

  harness.console.clearWrites()
  ext1.device.inject(encodeMcuFader(0, 0.82))
  const fader = harness.console.writes.find(
    (write) => write.address === '/ch/01/mix/fader',
  )
  assert.ok(fader)
  assert.equal(fader.args[0].type, 'f')
  assert.ok(Math.abs(Number(fader.args[0].value) - 0.82) < 0.001)

  ext1.device.inject(new Uint8Array([0x90, 16, 0x7f]))
  const mute = harness.console.writes.find(
    (write) => write.address === '/ch/01/mix/on',
  )
  assert.deepEqual(mute?.args, [{ type: 'i', value: 0 }])
})

test('console feedback updates faders and scribbles', async (t) => {
  const harness = await setup()
  t.after(() => harness.engine.stop())
  const ext1 = harness.devices.get('ext-1')
  assert.ok(ext1)

  const before = faderEvents(ext1.events).length
  harness.console.set('/ch/02/mix/fader', [{ type: 'f', value: 0.9 }])
  const after = faderEvents(ext1.events)
  assert.equal(after.length, before + 1)
  assert.ok(Math.abs(after[after.length - 1] - Math.round(0.9 * 16383)) <= 1)

  ext1.events.length = 0
  harness.console.set('/ch/02/config/name', [{ type: 's', value: 'Snare' }])
  assert.ok(scribbleTexts(ext1.events).includes('SNARE  '))
})

test('bank buttons move only their bound group and resync the surface', async (t) => {
  const harness = await setup()
  t.after(() => harness.engine.stop())
  const ext1 = harness.devices.get('ext-1')
  const xtouch = harness.devices.get('xtouch')
  assert.ok(ext1 && xtouch)

  harness.console.set('/ch/17/mix/fader', [{ type: 'f', value: 0.91 }])
  const before = faderEvents(ext1.events).length

  // transport-forward on the X-TOUCH is bound to the extender channel group.
  xtouch.device.inject(new Uint8Array([0x90, 92, 0x7f]))
  assert.equal(harness.layout.groupState('channels')?.offset, 16)
  assert.equal(harness.layout.groupState('dca')?.offset, 0)

  const after = faderEvents(ext1.events)
  assert.equal(after.length, before + 8)
  assert.ok(Math.abs(after[after.length - 8] - Math.round(0.91 * 16383)) <= 1)
})

test('select and mode buttons emit intents', async (t) => {
  const harness = await setup()
  t.after(() => harness.engine.stop())
  const xtouch = harness.devices.get('xtouch')
  assert.ok(xtouch)

  xtouch.device.inject(new Uint8Array([0x90, 24, 0x7f]))
  assert.deepEqual(harness.selected(), { kind: 'dca', id: 1 })
  // This mode keeps the full unit's master fader on Main L/R.
  assert.deepEqual(harness.layout.masterTarget(), { kind: 'main', id: 'st' })

  xtouch.device.inject(new Uint8Array([0x90, 54, 0x7f]))
  assert.equal(harness.modeRequest(), 'wide-24')
})
