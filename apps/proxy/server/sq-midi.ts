import { dbToLevel, levelToDb } from '../../../packages/core/level.ts'

/**
 * SQ NRPN helpers. The SQ uses 14-bit data-entry values and exposes channel
 * level/mute/pan on fixed parameter numbers. The level curve follows the
 * published linear-taper reference points closely enough for remote control;
 * a captured hardware trace can refine the interpolation later.
 */
export const SQ_NRPN = {
  mute: 0x00,
  dcaMute: 0x02,
  level: 0x40,
  pan: 0x50,
  dcaLevel: 0x4f,
} as const

/** Reference points from the SQ MIDI Protocol, linear taper. The table is
 * written as packed MIDI bytes (MSB<<8 | LSB), then expanded to 14-bit values. */
const LEVEL_POINTS: Array<[number, number]> = ([
  [-90, 0],
  [-89, 0x2416],
  [-85, 0x2771],
  [-80, 0x2c42],
  [-75, 0x3114],
  [-70, 0x3565],
  [-65, 0x3a37],
  [-60, 0x3f09],
  [-55, 0x435a],
  [-50, 0x482c],
  [-45, 0x4c7d],
  [-40, 0x514f],
  [-35, 0x5621],
  [-30, 0x5a72],
  [-20, 0x6416],
  [-10, 0x6d39],
  [0, 0x765c],
  [10, 0x7f7f],
] as Array<[number, number]>).map(([db, packed]) => [
  db,
  ((packed >> 8) << 7) | (packed & 0x7f),
])

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function sqLevelValue(level: number): number {
  const db = Number.isFinite(levelToDb(level)) ? levelToDb(level) : -90
  if (db <= LEVEL_POINTS[0][0]) return LEVEL_POINTS[0][1]
  for (let index = 0; index < LEVEL_POINTS.length - 1; index += 1) {
    const [dbA, valueA] = LEVEL_POINTS[index]
    const [dbB, valueB] = LEVEL_POINTS[index + 1]
    if (db >= dbA && db <= dbB) {
      const ratio = (db - dbA) / (dbB - dbA)
      return Math.round(valueA + ratio * (valueB - valueA))
    }
  }
  return LEVEL_POINTS[LEVEL_POINTS.length - 1][1]
}

export function sqLevelFromValue(value: number): number {
  const raw = clamp(value, 0, 0x7f7f)
  for (let index = 0; index < LEVEL_POINTS.length - 1; index += 1) {
    const [dbA, valueA] = LEVEL_POINTS[index]
    const [dbB, valueB] = LEVEL_POINTS[index + 1]
    if (raw >= valueA && raw <= valueB) {
      const ratio = (raw - valueA) / (valueB - valueA)
      return dbToLevel(dbA + ratio * (dbB - dbA))
    }
  }
  return raw >= 0x7f7f ? dbToLevel(10) : 0
}

export function sqNrpnAddress(msb: number, lsb: number): string {
  return `/nrpn/${msb}/${lsb}`
}

export function parseSqNrpnAddress(
  address: string,
): { msb: number; lsb: number } | null {
  const match = /^\/nrpn\/(\d+)\/(\d+)$/.exec(address)
  if (!match) return null
  const msb = Number(match[1])
  const lsb = Number(match[2])
  if (!Number.isInteger(msb) || !Number.isInteger(lsb)) return null
  if (msb < 0 || msb > 127 || lsb < 0 || lsb > 127) return null
  return { msb, lsb }
}

export interface NrpnEvent {
  msb: number
  lsb: number
  value: number
}

/**
 * Minimal NRPN decoder for the SQ's MIDI-over-TCP stream. The SQ sends both
 * data-entry bytes for level, mute and pan, so events are emitted on CC38.
 */
export class SqMidiDecoder {
  private buffer: number[] = []
  private msb: number | null = null
  private lsb: number | null = null
  private dataMsb: number | null = null

  push(data: Uint8Array): NrpnEvent[] {
    for (const byte of data) this.buffer.push(byte & 0xff)
    return this.parse()
  }

  reset(): void {
    this.buffer = []
    this.msb = null
    this.lsb = null
    this.dataMsb = null
  }

  private parse(): NrpnEvent[] {
    const events: NrpnEvent[] = []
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
        continue
      }
      if (status < 0x80) {
        this.buffer.shift()
        continue
      }
      if (this.buffer.length < 3) break
      const type = status & 0xf0
      const controller = this.buffer[1] & 0x7f
      const value = this.buffer[2] & 0x7f
      this.buffer.splice(0, 3)

      if (type !== 0xb0) continue
      if (controller === 99) {
        this.msb = value
      } else if (controller === 98) {
        this.lsb = value
      } else if (controller === 6) {
        this.dataMsb = value
      } else if (controller === 38) {
        if (this.msb !== null && this.lsb !== null) {
          events.push({
            msb: this.msb,
            lsb: this.lsb,
            value: ((this.dataMsb ?? 0) << 7) | value,
          })
        }
      }
    }
    return events
  }
}

export function encodeSqNrpn(
  address: string,
  value: number,
  channel = 0,
): Uint8Array | null {
  const nrpn = parseSqNrpnAddress(address)
  if (!nrpn) return null
  const clamped = clamp(Math.round(value), 0, 0x3fff)
  const status = 0xb0 | (channel & 0x0f)
  return new Uint8Array([
    status, 99, nrpn.msb,
    status, 98, nrpn.lsb,
    status, 6, (clamped >> 7) & 0x7f,
    status, 38, clamped & 0x7f,
  ])
}

export function encodeSqNrpnGet(address: string, channel = 0): Uint8Array | null {
  const nrpn = parseSqNrpnAddress(address)
  if (!nrpn) return null
  const status = 0xb0 | (channel & 0x0f)
  return new Uint8Array([
    status, 99, nrpn.msb,
    status, 98, nrpn.lsb,
    status, 96, 0x7f,
  ])
}
