import type { OscArgument, OscMessage } from '../../../packages/core/osc.ts'
import { dbToLevel, levelToDb } from '../../../packages/core/level.ts'
import type { DeskIdentity } from '../../../packages/core/xremote.ts'
import { parseIdentity } from '../../../packages/core/x32/identity.ts'
import { profileForMixer, type MixerId, type MixerProfile } from '../../../packages/core/mixers.ts'
import { xremotePlan } from './state.ts'
import {
  SQ_NRPN,
  sqLevelFromValue,
  sqLevelValue,
  sqNrpnAddress,
} from './sq-midi.ts'

export interface NativeMessage {
  address: string
  args: OscArgument[]
  types?: string
}

export interface NativeWrite {
  address: string
  args: OscArgument[]
  types?: string
}

export interface MixerAdapter {
  readonly profile: MixerProfile
  /** Native parameter paths queried during a full refresh. */
  refreshPlan(): string[]
  parseIdentity(args: OscArgument[]): DeskIdentity
  toCanonical(message: OscMessage): OscMessage | null
  toNative(address: string, args: OscArgument[]): NativeWrite | null
  /** OSC address sent to renew the event subscription. */
  subscription(localPort: number): NativeMessage
  /** OSC address used for a health check. */
  health(): NativeMessage
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function firstString(args: OscArgument[]): string {
  return args.find((arg): arg is string => typeof arg === 'string') ?? ''
}

function numberArg(args: OscArgument[], fallback = 0): number {
  // WING replies often start with a display string and end with the float/int
  // value, e.g. [sff] '-oo', 0.0, -144.0.
  for (let index = args.length - 1; index >= 0; index -= 1) {
    const value = args[index]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return fallback
}

function canonicalColor(value: number): number {
  return Math.max(0, Math.min(7, Math.round(value) - 1))
}

function nativeColor(value: number): number {
  return (Math.max(0, Math.min(7, Math.round(value))) % 8) + 1
}

function levelArg(db: number): number {
  return dbToLevel(db)
}

function dbArg(level: number): number {
  return levelToDb(Math.max(0, Math.min(1, level)))
}

export class X32Adapter implements MixerAdapter {
  readonly profile = profileForMixer('x32')

  refreshPlan(): string[] {
    return xremotePlan()
  }

  parseIdentity(args: OscArgument[]): DeskIdentity {
    return { ...parseIdentity(args), host: '', port: this.profile.defaultPort }
  }

  toCanonical(message: OscMessage): OscMessage {
    return message
  }

  toNative(address: string, args: OscArgument[]): NativeWrite {
    return { address, args }
  }

  subscription(): NativeMessage {
    return { address: '/xremote', args: [] }
  }

  health(): NativeMessage {
    return { address: '/xinfo', args: [] }
  }
}

/**
 * X-Air/XR native OSC is close to the X32 dialect, but bus and FX indices are
 * unpadded and matrix paths do not exist. The adapter keeps the canonical
 * X32-shaped store by translating those indices.
 */
export class XAirAdapter implements MixerAdapter {
  readonly profile = profileForMixer('xair')

  refreshPlan(): string[] {
    const addresses = new Set<string>()
    for (let channel = 1; channel <= 16; channel += 1) {
      const base = `/ch/${pad2(channel)}`
      for (const leaf of [
        'config/name',
        'config/color',
        'mix/fader',
        'mix/on',
        'mix/pan',
        'grp/dca',
      ]) {
        addresses.add(`${base}/${leaf}`)
      }
      for (let bus = 1; bus <= 6; bus += 1) {
        addresses.add(`${base}/mix/${pad2(bus)}/level`)
        addresses.add(`${base}/mix/${pad2(bus)}/on`)
      }
    }
    for (let bus = 1; bus <= 6; bus += 1) {
      const base = `/bus/${bus}`
      for (const leaf of ['config/name', 'mix/fader', 'mix/on', 'mix/pan']) {
        addresses.add(`${base}/${leaf}`)
      }
    }
    for (let dca = 1; dca <= 4; dca += 1) {
      const base = `/dca/${dca}`
      for (const leaf of ['config/name', 'fader', 'on']) {
        addresses.add(`${base}/${leaf}`)
      }
    }
    for (let fx = 1; fx <= 4; fx += 1) {
      const base = `/fx/${fx}`
      addresses.add(`${base}/type`)
      for (let par = 1; par <= 16; par += 1) {
        addresses.add(`${base}/par/${pad2(par)}`)
      }
    }
    for (let rtn = 1; rtn <= 4; rtn += 1) {
      const base = `/fxrtn/${pad2(rtn)}`
      for (const leaf of ['config/name', 'mix/fader', 'mix/on', 'mix/pan']) {
        addresses.add(`${base}/${leaf}`)
      }
    }
    for (let aux = 1; aux <= 2; aux += 1) {
      const base = `/auxin/${pad2(aux)}`
      for (const leaf of ['config/name', 'mix/fader', 'mix/on', 'mix/pan']) {
        addresses.add(`${base}/${leaf}`)
      }
    }
    for (const base of ['/main/st', '/main/m']) {
      for (const leaf of ['config/name', 'mix/fader', 'mix/on', 'mix/pan']) {
        addresses.add(`${base}/${leaf}`)
      }
    }
    return [...addresses]
  }

  parseIdentity(args: OscArgument[]): DeskIdentity {
    return { ...parseIdentity(args), host: '', port: this.profile.defaultPort }
  }

  toCanonical(message: OscMessage): OscMessage {
    const bus = /^\/bus\/(\d+)(\/.*)?$/.exec(message.address)
    if (bus) {
      return {
        ...message,
        address: `/bus/${pad2(Number(bus[1]))}${bus[2] ?? ''}`,
      }
    }
    const fx = /^\/fx\/(\d+)(\/.*)?$/.exec(message.address)
    if (fx) {
      return {
        ...message,
        address: `/fx/${pad2(Number(fx[1]))}${fx[2] ?? ''}`,
      }
    }
    return message
  }

  toNative(address: string, args: OscArgument[]): NativeWrite | null {
    if (address.startsWith('/mtx/')) return null
    const bus = /^\/bus\/(\d{2})(\/.*)?$/.exec(address)
    if (bus) {
      return { address: `/bus/${Number(bus[1])}${bus[2] ?? ''}`, args }
    }
    const fx = /^\/fx\/(\d{2})(\/.*)?$/.exec(address)
    if (fx) {
      return { address: `/fx/${Number(fx[1])}${fx[2] ?? ''}`, args }
    }
    return { address, args }
  }

  subscription(): NativeMessage {
    return { address: '/xremote', args: [] }
  }

  health(): NativeMessage {
    return { address: '/xinfo', args: [] }
  }
}

/**
 * WING native OSC uses unpadded indices, dB fader values and 1 = muted.
 * Canonical addresses stay X32-shaped so the existing UI and graph keep working.
 */
export class WingAdapter implements MixerAdapter {
  readonly profile = profileForMixer('wing')

  refreshPlan(): string[] {
    const addresses = new Set<string>()
    const addStrip = (kind: string, count: number) => {
      for (let index = 1; index <= count; index += 1) {
        const base = `/${kind}/${index}`
        for (const leaf of ['name', 'col', 'fdr', 'mute', 'pan']) {
          addresses.add(`${base}/${leaf}`)
        }
      }
    }

    addStrip('ch', 40)
    addStrip('aux', 8)
    addStrip('bus', 16)
    addStrip('mtx', 8)
    addStrip('main', 4)
    for (let index = 1; index <= 16; index += 1) {
      addresses.add(`/dca/${index}/name`)
      addresses.add(`/dca/${index}/fdr`)
      addresses.add(`/dca/${index}/mute`)
    }

    for (let source = 1; source <= 40; source += 1) {
      for (let bus = 1; bus <= 16; bus += 1) {
        addresses.add(`/ch/${source}/send/${bus}/lvl`)
        addresses.add(`/ch/${source}/send/${bus}/on`)
      }
    }
    for (let source = 1; source <= 8; source += 1) {
      for (let bus = 1; bus <= 16; bus += 1) {
        addresses.add(`/aux/${source}/send/${bus}/lvl`)
        addresses.add(`/aux/${source}/send/${bus}/on`)
      }
    }
    for (let source = 1; source <= 16; source += 1) {
      for (let matrix = 1; matrix <= 8; matrix += 1) {
        addresses.add(`/bus/${source}/send/MX${matrix}/lvl`)
        addresses.add(`/bus/${source}/send/MX${matrix}/on`)
      }
    }
    for (let main = 1; main <= 2; main += 1) {
      for (let matrix = 1; matrix <= 8; matrix += 1) {
        addresses.add(`/main/${main}/send/MX${matrix}/lvl`)
        addresses.add(`/main/${main}/send/MX${matrix}/on`)
      }
    }

    return [...addresses]
  }

  parseIdentity(args: OscArgument[]): DeskIdentity {
    const values = args.filter((arg): arg is string => typeof arg === 'string')
    const ip = values.find((value) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value)) ?? ''
    const model = values[3] ?? values.find((value) => /^(ngc|wing)/i.test(value)) ?? 'WING'
    const name = values[2] ?? values[1] ?? 'WING'
    const firmware = values[values.length - 1] ?? ''
    return {
      name: name || 'WING',
      model: model || 'WING',
      firmware: firmware === model ? '' : firmware,
      host: ip,
      port: this.profile.defaultPort,
    }
  }

  toCanonical(message: OscMessage): OscMessage | null {
    const parsed = parseWingAddress(message.address)
    if (!parsed) return null

    const value = numberArg(message.args)
    if (parsed.kind === 'dca') {
      const base = `/dca/${parsed.index}`
      if (parsed.leaf === 'fdr') {
        return canonical(base, 'fader', [levelArg(value)], 'f')
      }
      if (parsed.leaf === 'mute') {
        return canonical(base, 'on', [value ? 0 : 1], 'i')
      }
      if (parsed.leaf === 'name') {
        return canonical(base, 'config/name', [firstString(message.args)], 's')
      }
      return null
    }

    const target = canonicalBase(parsed.kind, parsed.index)
    if (!target) return null

    if (parsed.leaf === 'fdr') {
      return canonical(target, 'mix/fader', [levelArg(value)], 'f')
    }
    if (parsed.leaf === 'mute') {
      return canonical(target, 'mix/on', [value ? 0 : 1], 'i')
    }
    if (parsed.leaf === 'pan') {
      return canonical(
        target,
        'mix/pan',
        [(Math.max(-100, Math.min(100, value)) + 100) / 200],
        'f',
      )
    }
    if (parsed.leaf === 'name') {
      return canonical(
        target,
        'config/name',
        [firstString(message.args)],
        's',
      )
    }
    if (parsed.leaf === 'col') {
      return canonical(
        target,
        'config/color',
        [canonicalColor(value)],
        'i',
      )
    }

    if (parsed.send !== undefined) {
      const address =
        parsed.sendKind === 'bus'
          ? `mix/${pad2(parsed.send)}`
          : `mix/${pad2(parsed.send)}`
      const field = parsed.leaf === 'lvl' ? 'level' : parsed.leaf === 'on' ? 'on' : null
      if (!field) return null
      return field === 'level'
        ? canonical(target, `${address}/${field}`, [levelArg(value)], 'f')
        : canonical(target, `${address}/${field}`, [value ? 1 : 0], 'i')
    }

    return null
  }

  toNative(address: string, args: OscArgument[]): NativeWrite | null {
    const canonical = parseCanonical(address)
    if (!canonical) return null
    const value = numberArg(args)

    if (canonical.kind === 'dca') {
      if (canonical.leaf === 'fader') {
        return { address: `/dca/${canonical.index}/fdr`, args: [dbArg(value)] }
      }
      if (canonical.leaf === 'on') {
        return { address: `/dca/${canonical.index}/mute`, args: [value ? 0 : 1] }
      }
      if (canonical.leaf === 'config/name') {
        return { address: `/dca/${canonical.index}/name`, args: [firstString(args)] }
      }
      return null
    }

    const kind = nativeKind(canonical.kind)
    if (!kind) return null
    const base = `/${kind}/${canonical.index}`
    if (canonical.leaf === 'mix/fader') {
      return { address: `${base}/fdr`, args: [dbArg(value)] }
    }
    if (canonical.leaf === 'mix/on') {
      return { address: `${base}/mute`, args: [value ? 0 : 1] }
    }
    if (canonical.leaf === 'mix/pan') {
      return {
        address: `${base}/pan`,
        args: [Math.round(value * 200 - 100)],
      }
    }
    if (canonical.leaf === 'config/name') {
      return { address: `${base}/name`, args: [firstString(args)] }
    }
    if (canonical.leaf === 'config/color') {
      return { address: `${base}/col`, args: [nativeColor(value)] }
    }

    const send = /^mix\/(\d{2})\/(level|on)$/.exec(canonical.leaf)
    if (send) {
      const target = Number(send[1])
      if (canonical.kind === 'bus') {
        const prefix = `${base}/send/MX${target}`
        return send[2] === 'level'
          ? { address: `${prefix}/lvl`, args: [dbArg(value)] }
          : { address: `${prefix}/on`, args: [value ? 1 : 0] }
      }
      const suffix = send[2] === 'level' ? 'lvl' : 'on'
      return send[2] === 'level'
        ? { address: `${base}/send/${target}/${suffix}`, args: [dbArg(value)] }
        : { address: `${base}/send/${target}/${suffix}`, args: [value ? 1 : 0] }
    }

    return null
  }

  subscription(localPort: number): NativeMessage {
    return { address: `/%${localPort}/*s~`, args: [] }
  }

  health(): NativeMessage {
    return { address: '/?', args: [] }
  }
}

interface WingAddress {
  kind: 'ch' | 'aux' | 'bus' | 'main' | 'mtx' | 'dca'
  index: number
  leaf: string
  send?: number
  sendKind?: 'bus' | 'matrix'
}

function parseWingAddress(address: string): WingAddress | null {
  const match = /^\/(ch|aux|bus|main|mtx|dca)\/(\d+)\/(.+)$/.exec(address)
  if (!match) return null
  const kind = match[1] as WingAddress['kind']
  const index = Number(match[2])
  let rest = match[3]
  let send: number | undefined
  let sendKind: 'bus' | 'matrix' | undefined

  const busSend = /^send\/(\d+)\/(lvl|on)$/.exec(rest)
  if (busSend) {
    send = Number(busSend[1])
    sendKind = 'bus'
    rest = busSend[2]
  } else {
    const matrixSend = /^send\/MX(\d+)\/(lvl|on)$/.exec(rest)
    if (matrixSend) {
      send = Number(matrixSend[1])
      sendKind = 'matrix'
      rest = matrixSend[2]
    }
  }

  return { kind, index, leaf: rest, send, sendKind }
}

function canonicalBase(kind: WingAddress['kind'], index: number): string | null {
  if (kind === 'ch') return `/ch/${pad2(index)}`
  if (kind === 'aux') return `/auxin/${pad2(index)}`
  if (kind === 'bus') return `/bus/${pad2(index)}`
  if (kind === 'mtx') return `/mtx/${pad2(index)}`
  if (kind === 'main') {
    if (index === 1) return '/main/st'
    if (index === 2) return '/main/m'
    return null
  }
  return null
}

function nativeKind(kind: 'ch' | 'aux' | 'bus' | 'mtx' | 'main'): string {
  return kind
}

function canonical(
  base: string,
  leaf: string,
  args: OscArgument[],
  types: string,
): OscMessage {
  return { address: `${base}/${leaf}`, args, types }
}

interface CanonicalAddress {
  kind: 'ch' | 'aux' | 'bus' | 'mtx' | 'main' | 'dca'
  index: number
  leaf: string
}

function parseCanonical(address: string): CanonicalAddress | null {
  let match = /^\/ch\/(\d+)\/(.+)$/.exec(address)
  if (match) return { kind: 'ch', index: Number(match[1]), leaf: match[2] }
  match = /^\/auxin\/(\d+)\/(.+)$/.exec(address)
  if (match) return { kind: 'aux', index: Number(match[1]), leaf: match[2] }
  match = /^\/bus\/(\d+)\/(.+)$/.exec(address)
  if (match) return { kind: 'bus', index: Number(match[1]), leaf: match[2] }
  match = /^\/mtx\/(\d+)\/(.+)$/.exec(address)
  if (match) return { kind: 'mtx', index: Number(match[1]), leaf: match[2] }
  match = /^\/dca\/(\d+)\/(.+)$/.exec(address)
  if (match) return { kind: 'dca', index: Number(match[1]), leaf: match[2] }
  match = /^\/main\/(st|m)\/(.+)$/.exec(address)
  if (match) return { kind: 'main', index: match[1] === 'st' ? 1 : 2, leaf: match[2] }
  return null
}

export class SqAdapter implements MixerAdapter {
  readonly profile = profileForMixer('sq')

  refreshPlan(): string[] {
    const addresses: string[] = []
    for (let channel = 1; channel <= 48; channel += 1) {
      addresses.push(sqNrpnAddress(SQ_NRPN.level, channel - 1))
      addresses.push(sqNrpnAddress(SQ_NRPN.mute, channel - 1))
      addresses.push(sqNrpnAddress(SQ_NRPN.pan, channel - 1))
    }
    for (let dca = 1; dca <= 8; dca += 1) {
      addresses.push(sqNrpnAddress(SQ_NRPN.dcaLevel, 0x20 + dca - 1))
      addresses.push(sqNrpnAddress(SQ_NRPN.dcaMute, dca - 1))
    }
    return addresses
  }

  parseIdentity(): DeskIdentity {
    return {
      name: 'SQ',
      model: 'SQ',
      firmware: '',
      host: '',
      port: this.profile.defaultPort,
    }
  }

  toCanonical(message: OscMessage): OscMessage | null {
    const nrpn = parseSqNrpn(message.address)
    if (!nrpn) return null
    const raw = numberArg(message.args)
    const base = `/ch/${pad2(nrpn.channel)}`
    if (nrpn.kind === 'level') {
      return canonical(base, 'mix/fader', [sqLevelFromValue(raw)], 'f')
    }
    if (nrpn.kind === 'mute') {
      return canonical(base, 'mix/on', [raw ? 0 : 1], 'i')
    }
    if (nrpn.kind === 'pan') {
      return canonical(base, 'mix/pan', [Math.max(0, Math.min(1, raw / 0x3fff))], 'f')
    }
    const dca = `/dca/${nrpn.channel}`
    if (nrpn.kind === 'dca-level') {
      return canonical(dca, 'fader', [sqLevelFromValue(raw)], 'f')
    }
    if (nrpn.kind === 'dca-mute') {
      return canonical(dca, 'on', [raw ? 0 : 1], 'i')
    }
    return null
  }

  toNative(address: string, args: OscArgument[]): NativeWrite | null {
    const canonicalAddress = parseSqCanonical(address)
    if (!canonicalAddress) return null
    const value = numberArg(args)
    const { channel } = canonicalAddress
    if (canonicalAddress.kind === 'level') {
      return {
        address: sqNrpnAddress(SQ_NRPN.level, channel - 1),
        args: [sqLevelValue(value)],
        types: 'i',
      }
    }
    if (canonicalAddress.kind === 'mute') {
      return {
        address: sqNrpnAddress(SQ_NRPN.mute, channel - 1),
        args: [value ? 0 : 1],
        types: 'i',
      }
    }
    if (canonicalAddress.kind === 'pan') {
      return {
        address: sqNrpnAddress(SQ_NRPN.pan, channel - 1),
        args: [Math.round(Math.max(0, Math.min(1, value)) * 0x3fff)],
        types: 'i',
      }
    }
    if (canonicalAddress.kind === 'dca-level') {
      return {
        address: sqNrpnAddress(SQ_NRPN.dcaLevel, 0x20 + channel - 1),
        args: [sqLevelValue(value)],
        types: 'i',
      }
    }
    if (canonicalAddress.kind === 'dca-mute') {
      return {
        address: sqNrpnAddress(SQ_NRPN.dcaMute, channel - 1),
        args: [value ? 0 : 1],
        types: 'i',
      }
    }
    return null
  }

  subscription(): NativeMessage {
    return { address: '/noop', args: [] }
  }

  health(): NativeMessage {
    return { address: '/noop', args: [] }
  }
}

interface SqNrpnAddress {
  kind: 'level' | 'mute' | 'pan' | 'dca-level' | 'dca-mute'
  channel: number
}

function parseSqNrpn(address: string): SqNrpnAddress | null {
  const match = /^\/nrpn\/(\d+)\/(\d+)$/.exec(address)
  if (!match) return null
  const msb = Number(match[1])
  const lsb = Number(match[2])
  if (msb === SQ_NRPN.level && lsb < 48) return { kind: 'level', channel: lsb + 1 }
  if (msb === SQ_NRPN.mute && lsb < 48) return { kind: 'mute', channel: lsb + 1 }
  if (msb === SQ_NRPN.pan && lsb < 48) return { kind: 'pan', channel: lsb + 1 }
  if (msb === SQ_NRPN.dcaLevel && lsb >= 0x20 && lsb < 0x28) {
    return { kind: 'dca-level', channel: lsb - 0x20 + 1 }
  }
  if (msb === SQ_NRPN.dcaMute && lsb < 8) {
    return { kind: 'dca-mute', channel: lsb + 1 }
  }
  return null
}

interface SqCanonicalAddress {
  kind: 'level' | 'mute' | 'pan' | 'dca-level' | 'dca-mute'
  channel: number
}

function parseSqCanonical(address: string): SqCanonicalAddress | null {
  let match = /^\/ch\/(\d+)\/mix\/(fader|on|pan)$/.exec(address)
  if (match) {
    const kind = match[2] === 'fader' ? 'level' : match[2] === 'on' ? 'mute' : 'pan'
    return { kind, channel: Number(match[1]) }
  }
  match = /^\/dca\/(\d+)\/(fader|on)$/.exec(address)
  if (match) {
    return {
      kind: match[2] === 'fader' ? 'dca-level' : 'dca-mute',
      channel: Number(match[1]),
    }
  }
  return null
}

export function createMixerAdapter(mixer: MixerId | undefined): MixerAdapter {
  if (mixer === 'xair') return new XAirAdapter()
  if (mixer === 'wing') return new WingAdapter()
  if (mixer === 'sq') return new SqAdapter()
  return new X32Adapter()
}
