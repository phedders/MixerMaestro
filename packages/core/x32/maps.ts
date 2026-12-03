const COLORS: Record<number, string> = {
  0: '#5b6b72',
  1: '#e05252',
  2: '#7ac943',
  3: '#e8c547',
  4: '#4f8ff7',
  5: '#c95fd6',
  6: '#4fc3d9',
  7: '#e6edf0',
  8: '#4a5459',
  9: '#4f7a35',
  10: '#8a7a3a',
  11: '#3a5f8a',
  12: '#7a3f80',
  13: '#3a7a80',
  14: '#8a9296',
  15: '#aab4b8',
}

const COLOR_NAMES: Record<string, number> = {
  OFF: 0,
  RD: 1,
  GN: 2,
  YE: 3,
  BL: 4,
  MG: 5,
  CY: 6,
  WH: 7,
  OFFi: 8,
  RDi: 9,
  GNi: 10,
  YEi: 11,
  BLi: 12,
  MGi: 13,
  CYi: 14,
  WHi: 15,
}

export function colorFor(value: string | number | Uint8Array | undefined): string {
  if (typeof value === 'number') return COLORS[value] ?? COLORS[0]
  if (typeof value === 'string' && value in COLOR_NAMES) {
    return COLORS[COLOR_NAMES[value]]
  }
  return COLORS[0]
}

/** `/ch/NN/config/source` enum, 0..64. */
export function channelSourceLabel(index: number): string {
  if (index <= 0) return 'OFF'
  if (index <= 32) return `Local ${index}`
  if (index <= 38) return `Aux ${index - 32}`
  if (index === 39) return 'USB L'
  if (index === 40) return 'USB R'
  if (index <= 48) {
    const fx = index - 41
    return `FX ${Math.floor(fx / 2) + 1}${fx % 2 === 0 ? 'L' : 'R'}`
  }
  if (index <= 64) return `Bus ${String(index - 48).padStart(2, '0')}`
  return `Source ${index}`
}

export function parseChannelSource(value: string | number | Uint8Array | undefined): number {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !value) return 0
  const text = value.trim()
  const local = /^(?:In|Local)\s*(\d+)$/i.exec(text)
  if (local) return Number(local[1])
  const aux = /^Aux\s*(\d+)$/i.exec(text)
  if (aux) return 32 + Number(aux[1])
  if (/^USB\s*L$/i.test(text)) return 39
  if (/^USB\s*R$/i.test(text)) return 40
  const fx = /^Fx\s*(\d+)\s*([LR])$/i.exec(text)
  if (fx) return 41 + (Number(fx[1]) - 1) * 2 + (fx[2].toUpperCase() === 'L' ? 0 : 1)
  const bus = /^Bus\s*(\d+)$/i.exec(text)
  if (bus) return 48 + Number(bus[1])
  return 0
}

/** `/outputs/main/NN/src` enum, 0..76. */
export function outputSourceLabel(index: number): string {
  if (index <= 0) return 'OFF'
  if (index === 1) return 'Main L'
  if (index === 2) return 'Main R'
  if (index === 3) return 'M/C'
  if (index <= 19) return `MixBus ${String(index - 3).padStart(2, '0')}`
  if (index <= 25) return `Matrix ${index - 19}`
  if (index <= 57) return `Direct Ch ${String(index - 25).padStart(2, '0')}`
  if (index <= 65) return `Direct Aux ${index - 57}`
  if (index <= 73) {
    const fx = index - 66
    return `Direct FX ${Math.floor(fx / 2) + 1}${fx % 2 === 0 ? 'L' : 'R'}`
  }
  if (index === 74) return 'Monitor L'
  if (index === 75) return 'Monitor R'
  if (index === 76) return 'Talkback'
  return `Source ${index}`
}

export function parseOutputSource(value: string | number | Uint8Array | undefined): number {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !value) return 0
  const text = value.trim()
  if (/^Main\s*L$/i.test(text)) return 1
  if (/^Main\s*R$/i.test(text)) return 2
  if (/^(M\/C|Main\s*C)$/i.test(text)) return 3
  const bus = /^Mix\s*Bus\s*(\d+)$/i.exec(text)
  if (bus) return 3 + Number(bus[1])
  const matrix = /^Matrix\s*(\d+)$/i.exec(text)
  if (matrix) return 19 + Number(matrix[1])
  const direct = /^Direct(?:\s*Out)?\s*Ch\s*(\d+)$/i.exec(text)
  if (direct) return 25 + Number(direct[1])
  const directFx = /^Direct(?:\s*Out)?\s*FX\s*(\d+)\s*([LR])$/i.exec(text)
  if (directFx) {
    return 66 + (Number(directFx[1]) - 1) * 2 + (directFx[2].toUpperCase() === 'L' ? 0 : 1)
  }
  return 0
}

const INSERT_TYPES: Record<number, string> = {
  0: 'OFF',
  1: 'FX1L',
  2: 'FX1R',
  3: 'FX2L',
  4: 'FX2R',
  5: 'FX3L',
  6: 'FX3R',
  7: 'FX4L',
  8: 'FX4R',
  9: 'FX5L',
  10: 'FX5R',
  11: 'FX6L',
  12: 'FX6R',
  13: 'FX7L',
  14: 'FX7R',
  15: 'FX8L',
  16: 'FX8R',
  17: 'AUX1',
  18: 'AUX2',
  19: 'AUX3',
  20: 'AUX4',
  21: 'AUX5',
  22: 'AUX6',
}

export function parseInsertSelection(value: string | number | Uint8Array | undefined): {
  slot: number | null
  label: string | null
} {
  let index = 0
  if (typeof value === 'number') index = value
  else if (typeof value === 'string') {
    const compact = value.trim().replace(/\s+/g, '').toUpperCase()
    const found = Object.entries(INSERT_TYPES).find(
      ([, label]) => label === compact,
    )
    index = found ? Number(found[0]) : 0
  }

  const label = INSERT_TYPES[index] ?? null
  if (!label || label === 'OFF') return { slot: null, label: null }
  if (label.startsWith('FX')) {
    return { slot: Number(label.slice(2, 3)), label: label.replace('L', ' L').replace('R', ' R') }
  }
  return { slot: null, label: `Aux ${label.slice(3)}` }
}
