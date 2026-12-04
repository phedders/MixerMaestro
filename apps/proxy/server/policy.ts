/**
 * Who may change what.
 *
 * The X32 has no authentication of its own, so the proxy has to infer intent
 * from the OSC address:
 *
 *   read   - queries and any message under a writable-looking path with no
 *            arguments. Every role may issue these.
 *   mix    - moving faders, mutes, pans and sends on channels/buses/matrices/
 *            mains/DCAs. Operators and admins may issue these.
 *   admin  - everything else that changes the desk: names, colours, routing,
 *            preamps, inserts, FX, scenes, show/save/load and unknown action
 *            verbs. Admins only.
 *
 * Queries normally carry no arguments. Action commands such as `/scene/inc`
 * also carry none, so the last path segment is checked against a list of verbs
 * to keep a read-only client from saving or recalling a scene.
 */
import type { OscArgument } from '../../../packages/core/osc.ts'
import type { Role } from '../../../packages/core/xremote.ts'
import { roleAtLeast } from '../../../packages/core/xremote.ts'

export type Access = 'read' | 'mix' | 'admin'

/** Paths an operator may write: the live mixing surface. */
const MIX_WRITE =
  /^\/(?:(?:ch|bus|mtx)\/\d{2}\/(?:mix\/|grp\/)|(?:main\/(?:st|m)|dca\/\d)\/(?:mix\/|fader$|on$|pan$))/

/** Verbs that mutate something even when the message has no arguments. */
const ACTION_SEGMENTS = new Set([
  'add',
  'clear',
  'copy',
  'dec',
  'delete',
  'export',
  'go',
  'import',
  'inc',
  'load',
  'mute',
  'next',
  'panic',
  'paste',
  'pause',
  'play',
  'prev',
  'rec',
  'recall',
  'record',
  'redo',
  'remove',
  'rename',
  'reset',
  'save',
  'scan',
  'solo',
  'start',
  'stop',
  'store',
  'tap',
  'toggle',
  'undo',
  'unlink',
  'unmute',
])

const LOCAL_PREFIX = '/mixer-maestro'

/**
 * Parameter leaves whose last segment happens to be an action verb. They are
 * ordinary read/write values when they carry no arguments, so a no-argument
 * request is a query, not an action.
 */
const PARAMETER_ACTION_PATHS = /(?:\/grp\/(?:mute|solo)|\/config\/(?:mute|solo))$/

export function isLocalAddress(address: string): boolean {
  return address === LOCAL_PREFIX || address.startsWith(`${LOCAL_PREFIX}/`)
}

export function isAction(address: string, args: OscArgument[]): boolean {
  if (args.length > 0) return true
  const segment = address.split('/').filter(Boolean).pop()?.toLowerCase()
  if (!segment) return true
  if (PARAMETER_ACTION_PATHS.test(address)) return false
  return ACTION_SEGMENTS.has(segment)
}

export function accessFor(address: string, args: OscArgument[]): Access {
  if (!isAction(address, args)) return 'read'
  return MIX_WRITE.test(address) ? 'mix' : 'admin'
}

export function checkAccess(
  role: Role,
  address: string,
  args: OscArgument[],
): { allowed: boolean; access: Access } {
  const access = accessFor(address, args)
  if (access === 'read') return { allowed: true, access }
  if (access === 'mix') {
    return { allowed: roleAtLeast(role, 'operator'), access }
  }
  return { allowed: role === 'admin', access }
}

export function explainDenied(role: Role, access: Access): string {
  if (access === 'mix') {
    return `role "${role}" cannot change the mix; sign in as operator or admin`
  }
  return `role "${role}" cannot change console settings; sign in as admin`
}
