import type { ParamArg, ParamEntry } from '../../../packages/core/xremote.ts'
import {
  profileFor,
  slotAddresses,
  slotLabel,
  type SlotTarget,
  type SurfaceProfile,
  type SurfaceProtocol,
  type SurfaceUnitConfig,
} from '../../../packages/core/surfaces.ts'
import { SurfaceLayout } from './layout.ts'
import {
  McuDecoder,
  encodeMcuFader,
  encodeMcuLed,
  encodeMcuScribble,
  encodeMcuScribbleColors,
  type ButtonEvent,
  type McuEvent,
} from './mcu.ts'
import {
  GenericMidiDecoder,
  encodeGenericFader,
} from './generic-midi.ts'
import type { MidiEndpoint } from './transport.ts'

/**
 * The surface engine needs a tiny view of the console. The proxy adapter will
 * implement this on top of its parameter store and policy-checked OSC writes.
 */
export interface SurfaceConsole {
  get(address: string): ParamArg[] | undefined
  write(address: string, args: ParamArg[]): void
  subscribe(handler: (entry: ParamEntry) => void): () => void
}

export interface SurfaceLink {
  unit: SurfaceUnitConfig
  endpoint: MidiEndpoint
}

export interface SurfaceEngineOptions {
  layout: SurfaceLayout
  links: SurfaceLink[]
  console: SurfaceConsole
  onModeRequest?(modeId: string): void
  onSelect?(target: SlotTarget): void
  onEncoder?(
    unitId: string,
    index: number,
    delta: number,
    target: SlotTarget | null,
  ): void
  onSlotButton?(
    unitId: string,
    index: number,
    control: string,
    target: SlotTarget | null,
  ): void
  onAction?(unitId: string, control: string, target: string | undefined): void
  /** Raw decoded controller input, for the interactive input monitor. */
  onInput?(unitId: string, event: McuEvent): void
  now?(): number
}

type Field = 'fader' | 'on' | 'name' | 'color'

interface AddressRef {
  unitId: string
  index: number
  field: Field
  target: SlotTarget
}

interface SurfaceDecoder {
  push(data: Uint8Array): McuEvent[]
  reset(): void
}

interface UnitRuntime {
  unit: SurfaceUnitConfig
  endpoint: MidiEndpoint
  profile: SurfaceProfile
  protocol: SurfaceProtocol
  decoder: SurfaceDecoder
  channelFaders: number
  hasMaster: boolean
  slots: ReturnType<SurfaceLayout['unitSlots']>
  touched: Set<number>
  suppressUntil: Map<number, number>
  lastFader: Map<number, number>
  softTakeover: boolean
  softTakeoverThreshold: number
  latched: Set<number>
  latchTimers: Map<number, NodeJS.Timeout>
  lastScribble: Map<number, string>
  lastLed: Map<string, boolean>
  colorKey: string
  timers: Map<number, NodeJS.Timeout>
  removeMessage: (() => void) | null
  removeClose: (() => void) | null
}

const RESYNC_AFTER_MS = 300

export class SurfaceEngine {
  private readonly options: SurfaceEngineOptions
  private readonly layoutRef: { value: SurfaceLayout }
  private readonly console: SurfaceConsole
  private readonly units = new Map<string, UnitRuntime>()
  private readonly refs = new Map<string, AddressRef[]>()
  private unsubscribeConsole: (() => void) | null = null
  private started = false

  constructor(options: SurfaceEngineOptions) {
    this.options = options
    this.layoutRef = { value: options.layout }
    this.console = options.console

    for (const link of options.links) {
      const profile = profileFor(link.unit.model)
      const protocol = link.unit.protocol ?? profile.protocol
      const runtime: UnitRuntime = {
        unit: link.unit,
        endpoint: link.endpoint,
        profile,
        protocol,
        decoder:
          protocol === 'generic-midi'
            ? new GenericMidiDecoder()
            : new McuDecoder(profile.encoderRelative),
        channelFaders: profile.channelFaders,
        hasMaster: profile.masterFader,
        slots: [],
        touched: new Set(),
        suppressUntil: new Map(),
        lastFader: new Map(),
        softTakeover:
          link.unit.softTakeover ?? profile.motorFaders === false,
        softTakeoverThreshold: Math.max(
          0.005,
          Math.min(0.2, link.unit.softTakeoverThreshold ?? 0.02),
        ),
        latched: new Set(),
        latchTimers: new Map(),
        lastScribble: new Map(),
        lastLed: new Map(),
        colorKey: '',
        timers: new Map(),
        removeMessage: null,
        removeClose: null,
      }
      this.units.set(link.unit.id, runtime)
    }
  }

  get layout(): SurfaceLayout {
    return this.layoutRef.value
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.unsubscribeConsole = this.console.subscribe((entry) =>
      this.onConsoleParam(entry),
    )

    for (const runtime of this.units.values()) {
      await runtime.endpoint.open()
      runtime.removeMessage = runtime.endpoint.onMessage((data) =>
        this.onMidi(runtime, data),
      )
      runtime.removeClose = runtime.endpoint.onClose((reason) =>
        this.options.onAction?.(
          runtime.unit.id,
          'connection-lost',
          reason,
        ),
      )
    }

    this.refreshAll(true)
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsubscribeConsole?.()
    this.unsubscribeConsole = null

    for (const runtime of this.units.values()) {
      runtime.removeMessage?.()
      runtime.removeClose?.()
      for (const timer of runtime.timers.values()) clearTimeout(timer)
      runtime.timers.clear()
      for (const timer of runtime.latchTimers.values()) clearTimeout(timer)
      runtime.latchTimers.clear()
      runtime.latched.clear()
      runtime.endpoint.close()
    }
  }

  /** Install a new mode/layout. Group offsets survive according to config. */
  setLayout(layout: SurfaceLayout): void {
    this.layoutRef.value = layout
    for (const runtime of this.units.values()) {
      runtime.latched.clear()
      for (const timer of runtime.latchTimers.values()) clearTimeout(timer)
      runtime.latchTimers.clear()
    }
    if (this.started) this.refreshAll(true)
  }

  selected(): SlotTarget | null {
    return this.layout.selectedTarget() ?? null
  }

  refreshAll(force = false): void {
    if (!this.started) return
    this.rebuildRefs()

    for (const runtime of this.units.values()) {
      if (force) {
        runtime.lastFader.clear()
        runtime.lastScribble.clear()
        runtime.lastLed.clear()
        runtime.colorKey = ''
      }

      runtime.slots = this.layout.unitSlots(runtime.unit.id)
      this.refreshUnit(runtime)
      this.refreshMaster(runtime)
      this.refreshSelectLeds(runtime)
    }
  }

  private rebuildRefs(): void {
    this.refs.clear()
    for (const runtime of this.units.values()) {
      runtime.slots = this.layout.unitSlots(runtime.unit.id)
      for (const slot of runtime.slots) {
        if (!slot.addresses) continue
        this.addRef(slot.addresses.fader, {
          unitId: runtime.unit.id,
          index: slot.index,
          field: 'fader',
          target: slot.target,
        })
        this.addRef(slot.addresses.on, {
          unitId: runtime.unit.id,
          index: slot.index,
          field: 'on',
          target: slot.target,
        })
        this.addRef(slot.addresses.name, {
          unitId: runtime.unit.id,
          index: slot.index,
          field: 'name',
          target: slot.target,
        })
        if (slot.addresses.color) {
          this.addRef(slot.addresses.color, {
            unitId: runtime.unit.id,
            index: slot.index,
            field: 'color',
            target: slot.target,
          })
        }
      }

      if (runtime.hasMaster) {
        const master = this.masterSlot(runtime)
        if (master.addresses) {
          this.addRef(master.addresses.fader, {
            unitId: runtime.unit.id,
            index: 8,
            field: 'fader',
            target: master.target,
          })
        }
      }
    }
  }

  private addRef(address: string, ref: AddressRef): void {
    const list = this.refs.get(address)
    if (list) list.push(ref)
    else this.refs.set(address, [ref])
  }

  private onConsoleParam(entry: ParamEntry): void {
    const refs = this.refs.get(entry.address)
    if (!refs) return

    for (const ref of refs) {
      const runtime = this.units.get(ref.unitId)
      if (!runtime) continue
      if (ref.field === 'fader') {
        this.syncFader(runtime, ref.index, entry.args)
      } else if (ref.field === 'on') {
        this.syncMuteLed(runtime, ref.index, entry.args)
      } else if (ref.field === 'name') {
        this.syncScribble(runtime, ref.index)
      } else if (ref.field === 'color') {
        this.refreshColors(runtime)
      }
    }
  }

  private onMidi(runtime: UnitRuntime, data: Uint8Array): void {
    const events = runtime.decoder.push(data)
    for (const event of events) {
      this.options.onInput?.(runtime.unit.id, event)
      if (event.type === 'fader') {
        this.handleFader(runtime, event.index, event.value)
      } else if (event.type === 'touch') {
        this.handleTouch(runtime, event.index, event.touched)
      } else if (event.type === 'button') {
        this.handleButton(runtime, event)
      } else if (event.type === 'note' && event.pressed) {
        this.applyBinding(runtime, `note:${event.channel}:${event.note}`)
      } else if (event.type === 'encoder') {
        const slot =
          event.index < runtime.slots.length
            ? runtime.slots[event.index]
            : null
        if (runtime.profile.encoderFaders && slot?.addresses) {
          const current = numberFrom(
            argsValue(this.console.get(slot.addresses.fader)),
            0.75,
          )
          const next = Math.max(
            0,
            Math.min(1, current + event.delta * 0.01),
          )
          this.console.write(slot.addresses.fader, [
            { type: 'f', value: next },
          ])
          continue
        }
        this.options.onEncoder?.(
          runtime.unit.id,
          event.index,
          event.delta,
          slot?.target ?? null,
        )
      }
    }
  }

  private handleFader(runtime: UnitRuntime, index: number, value: number): void {
    const slot = index === 8 ? this.masterSlot(runtime) : runtime.slots[index]
    const addresses = slot?.addresses
    if (!slot || !addresses || slot.target.kind === 'empty') return

    if (runtime.softTakeover && !runtime.latched.has(index)) {
      const current = numberFrom(
        argsValue(this.console.get(addresses.fader)),
        0.75,
      )
      if (Math.abs(value - current) > runtime.softTakeoverThreshold) {
        const existing = runtime.latchTimers.get(index)
        if (existing) clearTimeout(existing)
        runtime.latchTimers.set(
          index,
          setTimeout(() => {
            runtime.latchTimers.delete(index)
            runtime.latched.delete(index)
          }, 1500),
        )
        return
      }
      runtime.latched.add(index)
    }

    const existingLatch = runtime.latchTimers.get(index)
    if (existingLatch) clearTimeout(existingLatch)
    runtime.latchTimers.set(
      index,
      setTimeout(() => {
        runtime.latchTimers.delete(index)
        runtime.latched.delete(index)
      }, 1500),
    )

    const now = this.now()
    runtime.suppressUntil.set(index, now + RESYNC_AFTER_MS)
    runtime.lastFader.set(index, Math.round(value * 16383))
    this.console.write(addresses.fader, [{ type: 'f', value }])
    this.scheduleResync(runtime, index)
  }

  private handleTouch(
    runtime: UnitRuntime,
    index: number,
    touched: boolean,
  ): void {
    if (touched) {
      runtime.touched.add(index)
      runtime.suppressUntil.set(index, this.now() + 5000)
      return
    }

    runtime.touched.delete(index)
    runtime.suppressUntil.delete(index)
    if (index === 8) {
      this.refreshMaster(runtime, true)
    } else {
      const slot = runtime.slots[index]
      if (slot?.addresses) {
        this.syncFader(
          runtime,
          index,
          this.console.get(slot.addresses.fader),
          true,
        )
      }
    }
  }

  private handleButton(runtime: UnitRuntime, event: ButtonEvent): void {
    if (!event.pressed) return

    const indexed =
      event.index !== undefined
        ? `${event.control}-${event.index + 1}`
        : event.control
    if (
      this.applyBinding(runtime, indexed) ||
      (event.index !== undefined && this.applyBinding(runtime, event.control))
    ) {
      return
    }

    if (event.index !== undefined) {
      const slot = runtime.slots[event.index]
      const addresses = slot?.addresses
      if (!slot || !addresses || slot.target.kind === 'empty') return

      if (event.control === 'mute') {
        const on = numberFrom(argsValue(this.console.get(addresses.on)), 1) !== 0
        this.console.write(addresses.on, [{ type: 'i', value: on ? 0 : 1 }])
        return
      }

      if (event.control === 'select') {
        this.layout.select(runtime.unit.id, event.index)
        this.rebuildRefs()
        this.refreshSelectLedsAll()
        this.refreshMasterAll()
        this.options.onSelect?.(slot.target)
        return
      }

      this.options.onSlotButton?.(
        runtime.unit.id,
        event.index,
        event.control,
        slot.target,
      )
    }
  }

  private applyBinding(runtime: UnitRuntime, control: string): boolean {
    const action = this.layout.binding(runtime.unit.id, control)
    if (!action) return false
    const result = this.layout.apply(action)
    this.options.onAction?.(
      runtime.unit.id,
      control,
      action.action === 'mode.activate' ? action.mode : undefined,
    )
    if (result.activateMode) {
      this.options.onModeRequest?.(result.activateMode)
    } else if (result.changed) {
      this.refreshAll(true)
    }
    return true
  }

  private refreshUnit(runtime: UnitRuntime): void {
    for (const slot of runtime.slots) {
      if (!slot.addresses || slot.target.kind === 'empty') {
        this.syncEmpty(runtime, slot.index)
        continue
      }
      this.syncMuteLed(runtime, slot.index, this.console.get(slot.addresses.on))
      this.syncScribble(runtime, slot.index)
      this.syncFader(
        runtime,
        slot.index,
        this.console.get(slot.addresses.fader),
        true,
      )
    }
    this.refreshColors(runtime)
  }

  private refreshMaster(runtime: UnitRuntime, force = false): void {
    if (!runtime.hasMaster) return
    const master = this.masterSlot(runtime)
    if (!master.addresses) return
    this.syncFader(
      runtime,
      8,
      this.console.get(master.addresses.fader),
      force,
    )
  }

  private refreshSelectLeds(runtime: UnitRuntime): void {
    const selected = this.layout.selectedTarget()
    for (const slot of runtime.slots) {
      const active = selected ? sameTarget(selected, slot.target) : false
      this.sendLed(runtime, `select-${slot.index}`, 24 + slot.index, active)
    }
  }

  private refreshSelectLedsAll(): void {
    for (const runtime of this.units.values()) this.refreshSelectLeds(runtime)
  }

  private refreshMasterAll(force = false): void {
    for (const runtime of this.units.values()) {
      if (runtime.hasMaster) this.refreshMaster(runtime, force)
    }
  }

  private syncFader(
    runtime: UnitRuntime,
    index: number,
    args: ParamArg[] | undefined,
    force = false,
  ): void {
    if (args === undefined || runtime.profile.faders === 0) return
    // Non-motorised faders only send position; writing back would fight the
    // user and trigger the unit's soft-takeover blink.
    if (runtime.profile.motorFaders === false) return
    const now = this.now()
    if (!force) {
      if (runtime.touched.has(index)) return
      if ((runtime.suppressUntil.get(index) ?? 0) > now) return
    }

    const value = Math.max(0, Math.min(1, numberFrom(argsValue(args), 0.75)))
    const raw = Math.round(value * 16383)
    const previous = runtime.lastFader.get(index)
    // A forced sync re-asserts the motor position even when we believe the unit
    // already has it. Controllers drop frames now and then, and a motor fader
    // that missed its last command snaps back to that older position on release.
    if (!force && previous !== undefined && Math.abs(previous - raw) <= 1) {
      return
    }
    runtime.lastFader.set(index, raw)
    this.send(
      runtime,
      runtime.protocol === 'generic-midi'
        ? encodeGenericFader(index, value)
        : encodeMcuFader(index, value),
    )
  }

  private syncMuteLed(
    runtime: UnitRuntime,
    index: number,
    args: ParamArg[] | undefined,
  ): void {
    const on = numberFrom(argsValue(args), 1) !== 0
    // `/mix/on` is 1 while the strip is unmuted; the MCU mute LED is the
    // opposite, so it lights only when the target is muted.
    this.sendLed(runtime, `mute-${index}`, 16 + index, !on)
  }

  private syncScribble(runtime: UnitRuntime, index: number): void {
    if (!runtime.profile.scribbles) return
    const slot = runtime.slots[index]
    const fallback = slot ? slotLabel(slot.target) : ''
    const name = slot?.addresses
      ? stringFrom(argsValue(this.console.get(slot.addresses.name)), fallback)
      : fallback
    const text = (name || fallback || '—').slice(0, 7)
    if (runtime.lastScribble.get(index) === text) return
    runtime.lastScribble.set(index, text)
    this.send(runtime, encodeMcuScribble(index, text))
  }

  private refreshColors(runtime: UnitRuntime): void {
    if (!this.profile(runtime).colors) return
    const colors = runtime.slots.map((slot) => {
      if (!slot.addresses?.color) return 0
      return Math.max(
        0,
        Math.min(7, Math.floor(numberFrom(argsValue(this.console.get(slot.addresses.color)), 0))),
      )
    })
    const key = colors.join(',')
    if (key === runtime.colorKey) return
    runtime.colorKey = key
    this.send(runtime, encodeMcuScribbleColors(colors))
  }

  private syncEmpty(runtime: UnitRuntime, index: number): void {
    this.sendLed(runtime, `mute-${index}`, 16 + index, false)
    this.sendLed(runtime, `select-${index}`, 24 + index, false)
    if (runtime.profile.scribbles && runtime.lastScribble.get(index) !== '') {
      runtime.lastScribble.set(index, '')
      this.send(runtime, encodeMcuScribble(index, ''))
    }
  }

  private sendLed(
    runtime: UnitRuntime,
    key: string,
    note: number,
    on: boolean,
  ): void {
    if (runtime.lastLed.get(key) === on) return
    runtime.lastLed.set(key, on)
    this.send(runtime, encodeMcuLed(note, on))
  }

  private masterSlot(_runtime: UnitRuntime): {
    target: SlotTarget
    addresses: ReturnType<typeof slotAddresses>
  } {
    const target = this.layout.masterTarget()
    if (target.kind === 'selected') {
      const selected = this.layout.selectedTarget()
      return {
        target: selected ?? { kind: 'empty' },
        addresses: selected ? slotAddresses(selected) : null,
      }
    }
    if (target.kind === 'none') {
      return { target: { kind: 'empty' }, addresses: null }
    }
    return { target, addresses: slotAddresses(target) }
  }

  private scheduleResync(runtime: UnitRuntime, index: number): void {
    const existing = runtime.timers.get(index)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      runtime.timers.delete(index)
      if (!this.started) return
      if (runtime.touched.has(index)) return
      if (index === 8) {
        this.refreshMaster(runtime, true)
        return
      }
      const slot = runtime.slots[index]
      if (!slot?.addresses) return
      this.syncFader(runtime, index, this.console.get(slot.addresses.fader), true)
    }, RESYNC_AFTER_MS + 40)
    runtime.timers.set(index, timer)
  }

  private send(runtime: UnitRuntime, data: Uint8Array): void {
    try {
      runtime.endpoint.send(data)
    } catch (error) {
      this.options.onAction?.(
        runtime.unit.id,
        'send-failed',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  private profile(runtime: UnitRuntime): SurfaceProfile {
    return runtime.profile
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}

function argsValue(args: ParamArg[] | undefined): string | number | undefined {
  const value = args?.[0]?.value
  return value
}

function numberFrom(value: string | number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function stringFrom(
  value: string | number | undefined,
  fallback: string,
): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return fallback
}

function sameTarget(a: SlotTarget, b: SlotTarget): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'empty' || b.kind === 'empty') return false
  if (a.kind === 'main' && b.kind === 'main') return a.id === b.id
  if (a.kind === 'main' || b.kind === 'main') return false
  return a.id === b.id
}
