import {
  paramNumber,
  paramString,
  type ParamEntry,
} from '../../../packages/core/xremote.ts'
import { formatDb, levelToDb } from '../../../packages/core/level.ts'

export type ParamMap = Map<string, ParamEntry>

export function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}

export function channelBase(id: number): string {
  return `/ch/${pad2(id)}`
}

export function busBase(id: number): string {
  return `/bus/${pad2(id)}`
}

export function auxBase(id: number): string {
  return `/auxin/${pad2(id)}`
}

export function matrixBase(id: number): string {
  return `/mtx/${pad2(id)}`
}

export function dcaBase(id: number): string {
  return `/dca/${id}`
}

export function numberAt(
  params: ParamMap,
  address: string,
  fallback = 0,
): number {
  return paramNumber(params.get(address), 0, fallback)
}

export function stringAt(
  params: ParamMap,
  address: string,
  fallback = '',
): string {
  return paramString(params.get(address), 0, fallback)
}

export function boolAt(
  params: ParamMap,
  address: string,
  fallback = false,
): boolean {
  const value = numberAt(params, address, fallback ? 1 : 0)
  return value !== 0
}

export function channelName(params: ParamMap, id: number): string {
  return stringAt(params, `${channelBase(id)}/config/name`) || `Ch ${pad2(id)}`
}

export function busName(params: ParamMap, id: number): string {
  return stringAt(params, `${busBase(id)}/config/name`) || `Bus ${pad2(id)}`
}

export function auxName(params: ParamMap, id: number): string {
  return stringAt(params, `${auxBase(id)}/config/name`) || `Aux ${pad2(id)}`
}

export function matrixName(params: ParamMap, id: number): string {
  return stringAt(params, `${matrixBase(id)}/config/name`) || `Mtx ${id}`
}

export function dcaName(params: ParamMap, id: number): string {
  return stringAt(params, `${dcaBase(id)}/config/name`) || `DCA ${id}`
}

export function mainName(params: ParamMap, id: 'st' | 'm'): string {
  return (
    stringAt(params, `/main/${id}/config/name`) ||
    (id === 'st' ? 'Main L/R' : 'Main M/C')
  )
}

export function faderLabel(level: number): string {
  return `${formatDb(levelToDb(level))} dB`
}

/** X32 strip colours: OFF, RD, GN, YE, BL, MG, CY, WH. */
export const STRIP_COLORS = [
  '#67757a',
  '#e05d63',
  '#69c56b',
  '#e0c341',
  '#4e9bd8',
  '#c06fd8',
  '#50c8c8',
  '#d9dee1',
]

export function stripColor(index: number): string {
  return STRIP_COLORS[index] ?? STRIP_COLORS[0]
}

export function meterHeat(level: number): number {
  if (!Number.isFinite(level) || level <= 0.0001) return 0
  const db = 20 * Math.log10(level)
  return Math.max(0, Math.min(1, (db + 54) / 54))
}

export function meterColor(level: number): string {
  const heat = meterHeat(level)
  if (heat >= 0.86) return '#f06c9b'
  if (heat >= 0.63) return '#f2b544'
  return '#6fd44a'
}

/** Source indexes 1..63, including the FX returns and bus direct outs. */
export function sourceLabel(index: number): string {
  if (index <= 0) return 'Off'
  if (index <= 32) return `Input ${index}`
  if (index <= 38) return `Aux ${index - 32}`
  if (index <= 40) return `USB ${index - 38}`
  if (index <= 48) return `FX ${index - 40}`
  if (index <= 64) return `Bus ${index - 48}`
  return `Source ${index}`
}

export function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return `${hours}h ago`
}
