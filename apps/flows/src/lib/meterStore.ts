import { useSyncExternalStore } from 'react'
import type { MeterFrame } from '../../../../packages/core/types.ts'

let current: MeterFrame | null = null
const listeners = new Set<() => void>()

export function setMeterFrame(frame: MeterFrame | null) {
  current = frame
  for (const listener of listeners) listener()
}

export function clearMeterFrame() {
  setMeterFrame(null)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const noSubscribe = () => () => {}

export function useMeterFrame(enabled = true): MeterFrame | null {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscribe,
    () => (enabled ? current : null),
    () => null,
  )
}
