import type { MeterFrame } from '../types.ts'

export type MeterState = Omit<MeterFrame, 'at'>

export function createMeterState(): MeterState {
  return {
    channels: Array.from({ length: 32 }, () => 0),
    aux: Array.from({ length: 8 }, () => 0),
    buses: Array.from({ length: 16 }, () => 0),
    matrices: Array.from({ length: 6 }, () => 0),
    mainL: 0,
    mainR: 0,
    mainSt: 0,
    mainM: 0,
    outputs: Array.from({ length: 16 }, () => 0),
    fx: Array.from({ length: 8 }, () => 0),
  }
}

/**
 * X32 meter replies are an OSC blob. The console we tested writes a
 * little-endian float count followed by that many little-endian float32s.
 * The protocol document also describes an 8-byte header, so support both.
 */
export function decodeMeterBlob(blob: Uint8Array): number[] {
  if (blob.length < 4) return []
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)

  for (const offset of [0, 4]) {
    if (offset + 4 > blob.length) continue
    const count = view.getUint32(offset, true)
    if (count > 0 && offset + 4 + count * 4 === blob.length) {
      return Array.from({ length: count }, (_, index) =>
        view.getFloat32(offset + 4 + index * 4, true),
      )
    }
  }

  return Array.from(
    { length: Math.floor(blob.length / 4) },
    (_, index) => view.getFloat32(index * 4, true),
  )
}

function setMeter(target: number[], index: number, value: number) {
  if (index < 0 || index >= target.length) return
  target[index] = Math.max(0, Math.min(8, value))
}

/**
 * X-Air meter replies are an OSC blob with a big-endian length prefix, a
 * little-endian channel count and little-endian int16 dBFS values scaled by
 * 256. Convert them to the linear amplitudes used by the rest of the UI.
 */
export function decodeXAirMeterBlob(blob: Uint8Array): number[] {
  if (blob.length < 8) return []
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)

  let count = view.getUint32(4, true)
  let offset = 8
  if (count === 0 || offset + count * 2 > blob.length) {
    count = view.getUint32(0, true)
    offset = 4
  }
  if (count === 0 || offset + count * 2 > blob.length) return []

  return Array.from({ length: count }, (_, index) => {
    const db = Math.max(-80, Math.min(0, view.getInt16(offset + index * 2, true) / 256))
    return Math.pow(10, db / 20)
  })
}

/**
 * Map the meter banks we subscribe to onto graph strips:
 *   /meters/2 -> buses, matrices, main L/R and M/C
 *   /meters/4 -> input channels and local outputs
 *   /meters/9 -> FX slots (2 send + 2 return meters each)
 */
export function applyMeterPacket(
  state: MeterState,
  address: string,
  values: number[],
): boolean {
  if (values.length === 0) return false

  if (address === '/meters/2') {
    for (let index = 0; index < 16; index += 1) {
      setMeter(state.buses, index, values[index] ?? 0)
    }
    for (let index = 0; index < 6; index += 1) {
      setMeter(state.matrices, index, values[16 + index] ?? 0)
    }
    state.mainL = Math.max(0, Math.min(8, values[22] ?? 0))
    state.mainR = Math.max(0, Math.min(8, values[23] ?? 0))
    state.mainSt = Math.max(state.mainL, state.mainR)
    state.mainM = Math.max(0, Math.min(8, values[24] ?? 0))
    return true
  }

  if (address === '/meters/4') {
    for (let index = 0; index < 32; index += 1) {
      setMeter(state.channels, index, values[index] ?? 0)
    }
    for (let index = 0; index < 8; index += 1) {
      setMeter(state.aux, index, values[32 + index] ?? 0)
    }
    for (let index = 0; index < 16; index += 1) {
      setMeter(state.outputs, index, values[40 + index] ?? 0)
    }
    return true
  }

  if (address === '/meters/9') {
    for (let slot = 0; slot < 8; slot += 1) {
      const base = slot * 4
      const level = Math.max(
        values[base] ?? 0,
        values[base + 1] ?? 0,
        values[base + 2] ?? 0,
        values[base + 3] ?? 0,
      )
      setMeter(state.fx, slot, level)
    }
    return true
  }

  // Not subscribed by default, but useful if a caller asks for /meters/0.
  if (address === '/meters/0') {
    for (let index = 0; index < 32; index += 1) {
      setMeter(state.channels, index, values[index] ?? 0)
    }
    for (let index = 0; index < 16; index += 1) {
      setMeter(state.buses, index, values[48 + index] ?? 0)
    }
    for (let index = 0; index < 6; index += 1) {
      setMeter(state.matrices, index, values[64 + index] ?? 0)
    }
    return true
  }

  return false
}

export function meterSnapshot(state: MeterState, at = Date.now()): MeterFrame {
  return {
    at,
    channels: [...state.channels],
    aux: [...state.aux],
    buses: [...state.buses],
    matrices: [...state.matrices],
    mainL: state.mainL,
    mainR: state.mainR,
    mainSt: state.mainSt,
    mainM: state.mainM,
    outputs: [...state.outputs],
    fx: [...state.fx],
  }
}
