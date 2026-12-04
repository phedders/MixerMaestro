import {
  controlForNote,
  slotButtonForNote,
  type McuEvent,
} from './mcu.ts'

/**
 * Generic MIDI control-surface convention.
 *
 * Faders:    channel N, CC 7 (absolute 0..127)
 * Encoders:  channel 0, CC 16..23 (relative V-pot data 1..63 / 65..127)
 * Buttons:   MCU-compatible note numbers on channel 0
 *
 * This is a practical default for class-compliant controllers and for
 * BCF2000/BCR2000 units running in a generic MIDI preset instead of MCU mode.
 */
export const GENERIC_MIDI = {
  faderCc: 7,
  encoderCc: 16,
} as const

export class GenericMidiDecoder {
  private buffer: number[] = []
  private runningStatus: number | null = null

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

      if (status >= 0xf8) {
        this.buffer.shift()
        continue
      }

      if (status >= 0xf0) {
        if (status === 0xf0) {
          const end = this.buffer.indexOf(0xf7)
          if (end < 0) break
          this.buffer.splice(0, end + 1)
        } else {
          this.buffer.shift()
        }
        this.runningStatus = null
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

      if (type === 0xb0) {
        if (data1 === GENERIC_MIDI.faderCc && channel < 8) {
          events.push({
            type: 'fader',
            index: channel,
            value: data2 / 127,
            raw: data2,
          })
          continue
        }

        if (
          channel === 0 &&
          data1 >= GENERIC_MIDI.encoderCc &&
          data1 < GENERIC_MIDI.encoderCc + 8
        ) {
          events.push({
            type: 'encoder',
            index: data1 - GENERIC_MIDI.encoderCc,
            delta: data2 === 0 ? 0 : data2 < 64 ? data2 : data2 - 128,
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

export function encodeGenericFader(index: number, value: number): Uint8Array {
  const channel = Math.max(0, Math.min(7, Math.floor(index)))
  const data = Math.round(Math.max(0, Math.min(1, value)) * 127)
  return new Uint8Array([0xb0 | channel, GENERIC_MIDI.faderCc, data & 0x7f])
}
