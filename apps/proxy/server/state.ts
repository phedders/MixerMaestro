import type { OscMessage } from '../../../packages/core/osc.ts'
import { toParamEntry, type ParamEntry } from '../../../packages/core/xremote.ts'
import { planAddresses } from '../../../packages/core/x32/plan.ts'

/**
 * The parameter set the proxy mirrors. It starts with everything the
 * signal-flow view already reads, then adds the extra paths the control UI
 * needs (output routing and the scene cue list).
 */
export function xremotePlan(): string[] {
  const addresses = new Set(planAddresses())

  for (const path of [
    '/config/routing/OUT/1-4',
    '/config/routing/OUT/5-8',
    '/config/routing/OUT/9-12',
    '/config/routing/OUT/13-16',
    '/config/routing/OUT/AUX',
    '/config/routing/OUT/P16',
  ]) {
    addresses.add(path)
  }

  // Scene cue list. The X32 exposes 100 scenes; querying all names once makes
  // the scene page instant and costs one round of UDP queries.
  for (let scene = 0; scene < 100; scene += 1) {
    addresses.add(`/-snap/${scene.toString().padStart(3, '0')}/name`)
  }

  return [...addresses]
}

/**
 * Last-known value of every mirrored address. Values are stored as decoded OSC
 * messages so a new Xremote subscriber can be replayed a byte-faithful copy
 * (including int vs float tags).
 */
export class ParamStore {
  private readonly params = new Map<string, OscMessage>()
  private generation = 0

  set(message: OscMessage): boolean {
    const previous = this.params.get(message.address)
    if (previous && sameMessage(previous, message)) return false
    this.params.set(message.address, {
      address: message.address,
      args: [...message.args],
      types: message.types,
    })
    this.generation += 1
    return true
  }

  get(address: string): OscMessage | undefined {
    const message = this.params.get(address)
    if (!message) return undefined
    return {
      address: message.address,
      args: [...message.args],
      types: message.types,
    }
  }

  has(address: string): boolean {
    return this.params.has(address)
  }

  get size(): number {
    return this.params.size
  }

  get version(): number {
    return this.generation
  }

  messages(): OscMessage[] {
    return [...this.params.values()].map((message) => ({
      address: message.address,
      args: [...message.args],
      types: message.types,
    }))
  }

  entries(prefix = ''): ParamEntry[] {
    const out: ParamEntry[] = []
    for (const message of this.params.values()) {
      if (prefix && !message.address.startsWith(prefix)) continue
      const entry = toParamEntry(message)
      if (entry) out.push(entry)
    }
    return out.sort((a, b) => a.address.localeCompare(b.address))
  }

  clear(): void {
    this.params.clear()
    this.generation += 1
  }
}

function sameMessage(a: OscMessage, b: OscMessage): boolean {
  if (a.types !== b.types) return false
  if (a.args.length !== b.args.length) return false
  for (let index = 0; index < a.args.length; index += 1) {
    const left = a.args[index]
    const right = b.args[index]
    if (left instanceof Uint8Array || right instanceof Uint8Array) {
      if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array)) {
        return false
      }
      if (left.length !== right.length) return false
      for (let byte = 0; byte < left.length; byte += 1) {
        if (left[byte] !== right[byte]) return false
      }
    } else if (left !== right) {
      return false
    }
  }
  return true
}
