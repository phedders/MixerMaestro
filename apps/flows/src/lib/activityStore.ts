import { useMemo, useSyncExternalStore } from 'react'

const EMPTY_MAP = new Map<string, number>()
const EMPTY_SET = new Set<string>()

let snapshot = EMPTY_MAP
const listeners = new Set<() => void>()

export function setActivity(nodes: Record<string, number>) {
  snapshot = new Map(Object.entries(nodes))
  for (const listener of listeners) listener()
}

export function clearActivity() {
  snapshot = EMPTY_MAP
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const noSubscribe = () => () => {}

/**
 * Node IDs heard within the requested window. The server keeps the timestamps;
 * the client only has to age them out for the chosen duration.
 */
export function useActiveNodeIds(
  windowSeconds: number,
  enabled: boolean,
): Set<string> {
  const activity = useSyncExternalStore(
    enabled ? subscribe : noSubscribe,
    () => (enabled ? snapshot : EMPTY_MAP),
    () => EMPTY_MAP,
  )

  return useMemo(() => {
    if (!enabled) return EMPTY_SET
    const maximumAge = windowSeconds * 1000
    const active = new Set<string>()
    for (const [id, age] of activity) {
      if (age <= maximumAge) active.add(id)
    }
    return active
  }, [activity, enabled, windowSeconds])
}
