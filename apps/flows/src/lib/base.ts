/**
 * Flows is served at `/flows` by the combined Proxy in production and at the
 * Vite root during development.
 */
export const FLOWS_BASE = import.meta.env.DEV ? '' : '/flows'

export function flowsUrl(path: string): string {
  return `${FLOWS_BASE}${path}`
}
