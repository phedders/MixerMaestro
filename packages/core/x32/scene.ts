import { unzipSync } from 'fflate'
import { dbToLevel } from '../level.ts'
import type { Snapshot } from '../types.ts'
import type { OscArgument } from '../osc.ts'
import { pad2 } from './util.ts'
import { parseChannelSource, parseOutputSource } from './maps.ts'
import { parseSnapshot } from './parse.ts'

type Raw = Map<string, OscArgument[]>

export interface SceneImport {
  snapshot: Snapshot
  sceneName: string
  version: string
}

export interface SceneEntry {
  path: string
  text: string
}

/**
 * The X32 writes scenes as one OSC-like address per line, but with positional
 * dB values rather than the binary OSC argument form:
 *
 *   /ch/01/mix ON  +2.1 ON +0 OFF -oo
 *   /ch/01/mix/01 ON -oo +0 PRE
 *   /ch/01/config "Kick" 1 RD 1
 *
 * This reader turns that into the same raw parameter map the live downloader
 * produces, then reuses the normal parser.
 */
export function parseScene(text: string, fileName = 'scene.scn'): SceneImport {
  const raw: Raw = new Map()
  let sceneName = ''
  let version = ''
  let headerSeen = false

  const source = text.replace(/^\uFEFF/, '')

  for (const original of source.split(/\r?\n/)) {
    const line = original.trim()
    if (!line) continue

    if (line.startsWith('#')) {
      if (!headerSeen) {
        const header = /^#([\d.]+)#/.exec(line)
        version = header?.[1] ?? ''
        const tokens = tokenize(line)
        sceneName = tokens[1]?.trim() ?? ''
        headerSeen = true
      }
      continue
    }

    if (!line.startsWith('/')) continue
    const tokens = tokenize(line)
    const address = tokens.shift()
    if (!address) continue
    applyLine(raw, address, tokens)
  }

  const name = sceneName || baseName(fileName)
  const snapshot = parseSnapshot(
    raw,
    {
      name,
      model: 'Scene file',
      firmware: version,
      port: 10023,
      globals: [],
    },
    'file',
    Date.now(),
  )

  return { snapshot, sceneName: name, version }
}

export function scenesInZip(bytes: Uint8Array): SceneEntry[] {
  const entries = unzipSync(bytes)
  const decoder = new TextDecoder()

  return Object.entries(entries)
    .filter(
      ([path]) =>
        /\.scn$/i.test(path) &&
        !path.includes('__MACOSX/') &&
        !path.endsWith('/'),
    )
    .map(([path, data]) => ({ path, text: decoder.decode(data) }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  )
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/\.scn$/i, '') || 'scene'
}

function tokenize(line: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let started = false

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]

    if (char === '\\' && line[index + 1] === '"') {
      current += '"'
      started = true
      index += 1
      continue
    }

    if (char === '"') {
      quoted = !quoted
      started = true
      continue
    }

    if (!quoted && /\s/.test(char)) {
      if (started || current) {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }

    current += char
    started = true
  }

  if (started || current) tokens.push(current)
  return tokens
}

function bool(token: string | undefined): boolean {
  return token === 'ON' || token === 'on' || token === '1'
}

function level(token: string | undefined): number {
  if (!token || token === '-oo' || token === '-∞') return 0
  const db = Number(token)
  return Number.isFinite(db) ? dbToLevel(db) : 0
}

function mask(token: string | undefined): number {
  if (!token) return 0
  if (!token.startsWith('%')) {
    const value = Number(token)
    if (Number.isFinite(value)) return value
  }
  const bits = token.replace('%', '')
  const value = Number.parseInt(bits, 2)
  return Number.isFinite(value) ? value : 0
}

function number(token: string | undefined): number {
  const value = Number(token)
  return Number.isFinite(value) ? value : 0
}

function applyLine(raw: Raw, address: string, args: string[]) {
  const parts = address.split('/').filter(Boolean)
  const family = parts[0]

  if (
    family === 'ch' ||
    family === 'bus' ||
    family === 'mtx' ||
    family === 'auxin'
  ) {
    return applyStrip(raw, family, parts, args)
  }

  if (family === 'main') {
    return applyMain(raw, parts, args)
  }

  if (family === 'dca') {
    const base = `/dca/${number(parts[1])}`
    if (parts[2] === 'config') {
      raw.set(`${base}/config/name`, [args[0] ?? ''])
      raw.set(`${base}/config/color`, [args[2] ?? 'OFF'])
      return
    }
    raw.set(`${base}/on`, [bool(args[0]) ? 1 : 0])
    raw.set(`${base}/fader`, [level(args[1])])
    return
  }

  if (family === 'outputs') {
    if (parts[1] === 'main' && parts[2] && parts.length === 3) {
      const id = pad2(number(parts[2]))
      const value = number(args[0])
      raw.set(`/outputs/main/${id}/src`, [
        value !== 0 ? value : parseOutputSource(args[0]),
      ])
    }
    return
  }

  if (family === 'fx') {
    const id = pad2(number(parts[1]))
    if (parts.length === 2) raw.set(`/fx/${id}/type`, [args[0] ?? ''])
    return
  }

  if (family === 'config') {
    applyConfig(raw, parts, args)
  }
}

function applyStrip(
  raw: Raw,
  family: 'ch' | 'bus' | 'mtx' | 'auxin',
  parts: string[],
  args: string[],
) {
  const id = number(parts[1])
  const base = `/${family}/${pad2(id)}`
  const rest = parts.slice(2)

  if (rest.length === 0) return

  switch (rest[0]) {
    case 'config': {
      if (rest.length === 1) {
        raw.set(`${base}/config/name`, [args[0] ?? ''])
        raw.set(`${base}/config/color`, [args[2] ?? 'OFF'])
        if (family === 'ch' && args[3] !== undefined) {
          const value = number(args[3])
          raw.set(`${base}/config/source`, [
            value !== 0 ? value : parseChannelSource(args[3]),
          ])
        }
      } else if (rest[1] === 'name') {
        raw.set(`${base}/config/name`, [args[0] ?? ''])
      } else if (rest[1] === 'color') {
        raw.set(`${base}/config/color`, [args[0] ?? 'OFF'])
      } else if (rest[1] === 'source') {
        raw.set(`${base}/config/source`, [number(args[0])])
      }
      return
    }

    case 'mix': {
      if (rest.length === 1) {
        raw.set(`${base}/mix/on`, [bool(args[0]) ? 1 : 0])
        raw.set(`${base}/mix/fader`, [level(args[1])])
        raw.set(`${base}/mix/st`, [bool(args[2]) ? 1 : 0])
        raw.set(`${base}/mix/pan`, [Number(args[3]) || 0])
        raw.set(`${base}/mix/mono`, [bool(args[4]) ? 1 : 0])
        raw.set(`${base}/mix/mlevel`, [level(args[5])])
        return
      }

      if (/^\d+$/.test(rest[1]) && rest.length === 2) {
        const target = pad2(number(rest[1]))
        raw.set(`${base}/mix/${target}/on`, [bool(args[0]) ? 1 : 0])
        raw.set(`${base}/mix/${target}/level`, [level(args[1])])
        return
      }

      if (/^\d+$/.test(rest[1]) && rest[2] === 'level') {
        raw.set(`${base}/mix/${pad2(number(rest[1]))}/level`, [level(args[0])])
        return
      }

      if (/^\d+$/.test(rest[1]) && rest[2] === 'on') {
        raw.set(`${base}/mix/${pad2(number(rest[1]))}/on`, [bool(args[0]) ? 1 : 0])
        return
      }

      if (rest[1] === 'fader') {
        raw.set(`${base}/mix/fader`, [level(args[0])])
      } else if (rest[1] === 'on') {
        raw.set(`${base}/mix/on`, [bool(args[0]) ? 1 : 0])
      } else if (rest[1] === 'st') {
        raw.set(`${base}/mix/st`, [bool(args[0]) ? 1 : 0])
      } else if (rest[1] === 'mono') {
        raw.set(`${base}/mix/mono`, [bool(args[0]) ? 1 : 0])
      } else if (rest[1] === 'mlevel') {
        raw.set(`${base}/mix/mlevel`, [level(args[0])])
      } else if (rest[1] === 'pan') {
        raw.set(`${base}/mix/pan`, [Number(args[0]) || 0])
      }
      return
    }

    case 'insert': {
      if (rest.length === 1) {
        raw.set(`${base}/insert/on`, [bool(args[0]) ? 1 : 0])
        raw.set(`${base}/insert/pos`, [args[1] === 'POST' ? 1 : 0])
        raw.set(`${base}/insert/sel`, [args[2] ?? 'OFF'])
      } else if (rest[1] === 'on') {
        raw.set(`${base}/insert/on`, [bool(args[0]) ? 1 : 0])
      } else if (rest[1] === 'pos') {
        raw.set(`${base}/insert/pos`, [args[0] === 'POST' ? 1 : 0])
      } else if (rest[1] === 'sel') {
        raw.set(`${base}/insert/sel`, [args[0] ?? 'OFF'])
      }
      return
    }

    case 'grp': {
      raw.set(`${base}/grp/dca`, [mask(args[0])])
      return
    }

    default:
      return
  }
}

function applyMain(raw: Raw, parts: string[], args: string[]) {
  const id = parts[1] === 'm' ? 'm' : 'st'
  const base = `/main/${id}`
  const rest = parts.slice(2)

  if (rest.length === 0) return

  switch (rest[0]) {
    case 'config':
      raw.set(`${base}/config/name`, [args[0] ?? ''])
      return
    case 'mix':
      if (rest.length === 1) {
        raw.set(`${base}/mix/on`, [bool(args[0]) ? 1 : 0])
        raw.set(`${base}/mix/fader`, [level(args[1])])
        raw.set(`${base}/mix/pan`, [Number(args[2]) || 0])
      } else if (/^\d+$/.test(rest[1]) && rest.length === 2) {
        const target = pad2(number(rest[1]))
        raw.set(`${base}/mix/${target}/on`, [bool(args[0]) ? 1 : 0])
        raw.set(`${base}/mix/${target}/level`, [level(args[1])])
      }
      return
    case 'insert':
      raw.set(`${base}/insert/on`, [bool(args[0]) ? 1 : 0])
      raw.set(`${base}/insert/pos`, [args[1] === 'POST' ? 1 : 0])
      raw.set(`${base}/insert/sel`, [args[2] ?? 'OFF'])
      return
    default:
      return
  }
}

function applyConfig(raw: Raw, parts: string[], args: string[]) {
  if (parts[1] === 'mono') {
    raw.set('/config/mono/mode', [args[0] ?? ''])
    return
  }

  if (parts[1] === 'routing') {
    if (parts.length === 2) {
      raw.set('/config/routing/routswitch', [args[0] ?? ''])
      return
    }

    if (parts[2] === 'IN') {
      const blocks = ['/config/routing/IN/1-8', '/config/routing/IN/9-16', '/config/routing/IN/17-24', '/config/routing/IN/25-32', '/config/routing/IN/AUX']
      blocks.forEach((path, index) => {
        if (args[index] !== undefined) raw.set(path, [args[index]])
      })
    }
    return
  }

  if (parts[1] === 'userrout' && parts[2] === 'in') {
    for (let input = 1; input <= 32; input += 1) {
      const value = args[input - 1]
      if (value !== undefined) {
        raw.set(`/config/userrout/in/${pad2(input)}`, [number(value)])
      }
    }
    return
  }

  if (parts[1] === 'auxlink') {
    for (let pair = 1; pair <= 8; pair += 2) {
      const value = args[(pair - 1) / 2]
      if (value !== undefined) {
        raw.set(`/config/auxlink/${pair}-${pair + 1}`, [bool(value) ? 1 : 0])
      }
    }
  }
}
