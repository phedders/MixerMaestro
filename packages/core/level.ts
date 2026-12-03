/**
 * X32 "level" parameter conversion.
 *
 * The console normalises every level to 0..1. The mapping is piecewise linear
 * in dB, with 0 as -∞ and 0.75 as unity:
 *
 *   0.0      -∞
 *   0.0625   -60 dB
 *   0.25     -30 dB
 *   0.5      -10 dB
 *   0.75       0 dB
 *   1.0      +10 dB
 *
 * Source: unofficial X32/M32 OSC remote protocol, "level" type.
 */

export function levelToDb(level: number): number {
  const value = Math.min(1, Math.max(0, level))
  if (value <= 0) return -Infinity
  if (value <= 0.0625) return -90 + 480 * value
  if (value <= 0.25) return -60 + 160 * (value - 0.0625)
  if (value <= 0.5) return -30 + 80 * (value - 0.25)
  return -10 + 40 * (value - 0.5)
}

export function dbToLevel(db: number): number {
  if (!Number.isFinite(db)) return 0
  if (db <= -60) return Math.max(0, (db + 90) / 480)
  if (db <= -30) return 0.0625 + (db + 60) / 160
  if (db <= -10) return 0.25 + (db + 30) / 80
  return Math.min(1, 0.5 + (db + 10) / 40)
}

export function formatDb(db: number | null, precision = 1): string {
  if (db === null || !Number.isFinite(db)) return '-∞'
  const fixed = db.toFixed(precision)
  return db > 0 ? `+${fixed}` : fixed
}

export function formatLevel(level: number): string {
  return formatDb(levelToDb(level))
}
