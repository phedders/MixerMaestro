export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
