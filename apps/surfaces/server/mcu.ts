/**
 * Minimal Mackie Control (MCU) codec.
 *
 * The X-TOUCH and X-TOUCH EXTENDER both speak this in MCU mode. We only need
 * the subset used by the surface router: motor faders, buttons/LEDs, encoders,
 * fader touch and scribble-strip text.
 *
 * Faders are 14-bit pitch-bend values on channels 1..9 (channel 9 is the full
 * X-TOUCH master fader). Buttons are notes; LEDs are note-on messages sent back
 * to the surface. Scribble text uses the standard MCU SysEx label message.
 */
import type { SurfaceControl } from '../../../packages/core/surfaces.ts'

export const MCU = {
  rec: 0,
  solo: 8,
  mute: 16,
  select: 24,
  encoderPush: 32,
  bankLeft: 46,
  bankRight: 47,
  channelLeft: 48,
  channelRight: 49,
  flip: 50,
  globalView: 51,
  f1: 54,
  f8: 61,
  transportLoop: 86,
  transportRewind: 91,
  transportForward: 92,
  transportStop: 93,
  transportPlay: 94,
  transportRecord: 95,
} as const

export const MCU_CONTROL_NOTES: Record<SurfaceControl, number> = {
  'bank-left': MCU.bankLeft,
  'bank-right': MCU.bankRight,
  'channel-left': MCU.channelLeft,
  'channel-right': MCU.channelRight,
  'transport-rewind': MCU.transportRewind,
  'transport-forward': MCU.transportForward,
  'transport-stop': MCU.transportStop,
  'transport-play': MCU.transportPlay,
  'transport-record': MCU.transportRecord,
  'transport-loop': MCU.transportLoop,
  flip: MCU.flip,
  'global-view': MCU.globalView,
  f1: MCU.f1,
  f2: MCU.f1 + 1,
  f3: MCU.f1 + 2,
  f4: MCU.f1 + 3,
  f5: MCU.f1 + 4,
  f6: MCU.f1 + 5,
  f7: MCU.f1 + 6,
  f8: MCU.f1 + 7,
}

export type SlotButton = 'rec' | 'solo' | 'mute' | 'select' | 'encoder-push'

export interface FaderEvent {
  type: 'fader'
  index: number
  /** Normalised 0..1 target. */
  value: number
  raw: number
}

export interface EncoderEvent {
  type: 'encoder'
  index: number
  delta: number
  raw: number
}

export interface ButtonEvent {
  type: 'button'
  /** Slot buttons include an index; transport/bank buttons do not. */
  control: string
  index?: number
  note: number
  pressed: boolean
  velocity: number
}

export interface NoteEvent {
  type: 'note'
  channel: number
  note: number
  velocity: number
  pressed: boolean
}

export interface TouchEvent {
  type: 'touch'
  /** 0..7 channel faders, 8 for the full unit's master fader. */
  index: number
  touched: boolean
}

export interface SysexEvent {
  type: 'sysex'
  bytes: number[]
}

export type McuEvent =
  | FaderEvent
  | EncoderEvent
  | ButtonEvent
  | TouchEvent
  | NoteEvent
  | SysexEvent

const SLOT_BUTTON_OFFSETS: [number, SlotButton][] = [
  [MCU.rec, 'rec'],
  [MCU.solo, 'solo'],
  [MCU.mute, 'mute'],
  [MCU.select, 'select'],
  [MCU.encoderPush, 'encoder-push'],
]

export function slotButtonForNote(
  note: number,
): { control: SlotButton; index: number } | null {
  for (const [offset, control] of SLOT_BUTTON_OFFSETS) {
    if (note >= offset && note < offset + 8) {
      return { control, index: note - offset }
    }
  }
  return null
}

export function controlForNote(note: number): SurfaceControl | null {
  // The M-VAVE SMC-Mixer uses the MCU layout for transport and banking but
  // puts channel-left/right on the direction arrows.
  if (note === 98) return 'channel-left'
  if (note === 99) return 'channel-right'

  for (const [control, value] of Object.entries(MCU_CONTROL_NOTES) as [
    SurfaceControl,
    number,
  ][]) {
    if (value === note) return control
  }
  return null
}

export function noteForControl(
  control: SurfaceControl | SlotButton,
  index = 0,
): number {
  if (control === 'rec') return MCU.rec + index
  if (control === 'solo') return MCU.solo + index
  if (control === 'mute') return MCU.mute + index
  if (control === 'select') return MCU.select + index
  if (control === 'encoder-push') return MCU.encoderPush + index
  return MCU_CONTROL_NOTES[control]
}

/**
 * Incremental MIDI parser. RTP-MIDI may split SysEx across packets; keeping a
 * small buffer here means the surface driver can simply feed every datagram.
 */
export class McuDecoder {
  private buffer: number[] = []
  private runningStatus: number | null = null
  private readonly encoderRelative: 'twos-complement' | 'signbit'

  constructor(
    encoderRelative: 'twos-complement' | 'signbit' = 'twos-complement',
  ) {
    this.encoderRelative = encoderRelative
  }

  push(data: Uint8Array | number[]): McuEvent[] {
    for (const byte of data) this.buffer.push(byte & 0xff)
    return this.parse()
  }

  reset(): void {
    this.buffer = []
    this.runningStatus = null
  }

  private parse(): McuEvent[] {
    const events: McuEvent[] = []

    while (this.buffer.length > 0) {
      const status = this.buffer[0]

      if (status === 0xf0) {
        const end = this.buffer.indexOf(0xf7)
        if (end < 0) break
        events.push({ type: 'sysex', bytes: this.buffer.slice(0, end + 1) })
        this.buffer.splice(0, end + 1)
        this.runningStatus = null
        continue
      }

      if (status >= 0xf8) {
        // Real-time bytes can appear anywhere; clock/active-sense are ignored.
        this.buffer.shift()
        continue
      }

      if (status >= 0xf0) {
        // Other system messages are not used by MCU mode.
        this.buffer.shift()
        continue
      }

      let messageStatus = status
      let dataStart = 1
      if (status < 0x80) {
        if (this.runningStatus === null) {
          this.buffer.shift()
          continue
        }
        messageStatus = this.runningStatus
        dataStart = 0
      }

      const type = messageStatus & 0xf0
      const channel = messageStatus & 0x0f
      const dataLength =
        type === 0xc0 || type === 0xd0 ? 1 : type >= 0x80 && type <= 0xe0 ? 2 : 0
      if (dataLength === 0) {
        this.buffer.shift()
        continue
      }
      if (this.buffer.length < dataStart + dataLength) break

      const data1 = this.buffer[dataStart] & 0x7f
      const data2 =
        dataLength > 1 ? (this.buffer[dataStart + 1] & 0x7f) : 0
      this.buffer.splice(0, dataStart + dataLength)
      if (status >= 0x80) this.runningStatus = status

      if (type === 0xe0) {
        const raw = (data2 << 7) | data1
        events.push({
          type: 'fader',
          index: channel,
          value: raw / 16383,
          raw,
        })
        continue
      }

      if (type === 0xb0) {
        if (data1 >= 16 && data1 < 24) {
          const delta =
            data2 === 0
              ? 0
              : this.encoderRelative === 'signbit'
                ? data2 & 0x40
                  ? -(data2 & 0x3f)
                  : data2 & 0x3f
                : data2 < 64
                  ? data2
                  : data2 - 128
          events.push({
            type: 'encoder',
            index: data1 - 16,
            delta,
            raw: data2,
          })
        }
        continue
      }

      if (type === 0x90 || type === 0x80) {
        const pressed = type === 0x90 && data2 > 0
        if (data1 >= 0x68 && data1 <= 0x70) {
          events.push({
            type: 'touch',
            index: data1 - 0x68,
            touched: pressed,
          })
          continue
        }
        const slot = slotButtonForNote(data1)
        const control = controlForNote(data1)
        if (slot || control) {
          events.push({
            type: 'button',
            control: slot?.control ?? control ?? '',
            ...(slot ? { index: slot.index } : {}),
            note: data1,
            pressed,
            velocity: data2,
          })
        } else {
          events.push({
            type: 'note',
            channel,
            note: data1,
            velocity: data2,
            pressed,
          })
        }
      }
    }

    return events
  }
}

/** Encode a fader target. index 8 is the X-TOUCH master fader. */
export function encodeMcuFader(index: number, value: number): Uint8Array {
  const channel = Math.max(0, Math.min(8, Math.floor(index)))
  const raw = Math.round(Math.max(0, Math.min(1, value)) * 16383)
  return new Uint8Array([0xe0 | channel, raw & 0x7f, (raw >> 7) & 0x7f])
}

export function encodeMcuLed(note: number, on: boolean): Uint8Array {
  return new Uint8Array([0x90, note & 0x7f, on ? 0x7f : 0x00])
}

export function encodeMcuButtonLed(
  control: SurfaceControl | SlotButton,
  on: boolean,
  index = 0,
): Uint8Array {
  return encodeMcuLed(noteForControl(control, index), on)
}

/**
 * Standard MCU seven-character label. offset is the character offset into the
 * eight-strip display (0, 7, 14, ...).
 */
export function encodeMcuScribble(index: number, text: string): Uint8Array {
  const label = sanitizeLabel(text, 7)
  const offset = Math.max(0, Math.min(49, Math.floor(index) * 7))
  return new Uint8Array([
    0xf0,
    0x00,
    0x00,
    0x66,
    0x14,
    0x12,
    offset,
    ...label,
    0xf7,
  ])
}

/**
 * Reverse-engineered X-TOUCH colour SysEx, as used by several DAW scripts.
 * Treat it as optional: profiles without colour ignore it, and the exact
 * firmware behaviour should be confirmed against the real units.
 */
export function encodeMcuScribbleColors(colors: number[]): Uint8Array {
  const values = Array.from({ length: 8 }, (_, index) =>
    Math.max(0, Math.min(7, Math.floor(colors[index] ?? 0))),
  )
  return new Uint8Array([
    0xf0,
    0x00,
    0x00,
    0x66,
    0x15,
    0x72,
    ...values,
    0xf7,
  ])
}

function sanitizeLabel(text: string, length: number): number[] {
  const out: number[] = []
  for (const char of text.toUpperCase()) {
    const code = char.charCodeAt(0)
    if (code >= 0x20 && code <= 0x7e) out.push(code)
    if (out.length === length) break
  }
  while (out.length < length) out.push(0x20)
  return out
}
