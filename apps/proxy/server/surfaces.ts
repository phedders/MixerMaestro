import {
  profileFor,
  type SurfaceAction,
  type SurfaceRuntimeState,
  type SurfaceSystemConfig,
} from '../../../packages/core/surfaces.ts'
import type { LogLevel } from './config.ts'
import type { XRemoteProxy } from './proxy.ts'
import { SurfaceEngine } from '../../surfaces/server/engine.ts'
import { SurfaceModeManager } from '../../surfaces/server/manager.ts'
import { ProxySurfaceConsole } from '../../surfaces/server/proxy-console.ts'
import { createWsBridgeEndpoint } from '../../surfaces/server/ws-bridge.ts'
import { createRtpMidiEndpoint } from '../../surfaces/server/rtp-midi.ts'
import type { McuEvent } from '../../surfaces/server/mcu.ts'
import type { LayoutProfiles } from '../../surfaces/server/layout.ts'
import type { MidiEndpoint } from '../../surfaces/server/transport.ts'

export interface SurfaceUnitStatus {
  id: string
  model: string
  transport: string
  connected: boolean
}

export interface SurfaceInputState {
  unitId: string
  at: number
  faders: Array<number | null>
  encoders: Array<number | null>
  buttons: Record<string, boolean>
  last: {
    type: string
    label: string
    value?: string
  } | null
}

export interface SurfacesStatus {
  modeId: string
  modes: { id: string; name: string }[]
  state: SurfaceRuntimeState
  units: SurfaceUnitStatus[]
  inputs: Record<string, SurfaceInputState>
}

export interface LearnedBinding {
  control: string
  modeId: string
}

export interface SurfacesRuntime {
  status(): SurfacesStatus
  setMode(modeId: string): SurfacesStatus
  /** Wait for the next button/note press on a unit, then bind it. */
  learn(unitId: string, action: SurfaceAction, timeoutMs?: number): Promise<LearnedBinding>
  stop(): void
}

export function validateSurfacesConfig(system: SurfaceSystemConfig): void {
  const profiles: LayoutProfiles = {}
  for (const unit of system.units) profiles[unit.id] = profileFor(unit.model)
  new SurfaceModeManager(system, profiles)
}

/**
 * Start the configured MIDI surfaces against the running proxy. The proxy's
 * parameter store and policy-checked writes are the console side; controllers
 * arrive through an av-ws-bridge WebSocket for now.
 */
export async function startSurfaces(
  proxy: XRemoteProxy,
  system: SurfaceSystemConfig,
  log: (level: LogLevel, message: string) => void,
  persist?: (system: SurfaceSystemConfig) => void,
): Promise<SurfacesRuntime> {
  const profiles: LayoutProfiles = {}
  for (const unit of system.units) {
    profiles[unit.id] = profileFor(unit.model)
  }

  const links: { unit: SurfaceSystemConfig['units'][number]; endpoint: MidiEndpoint }[] = []
  const endpoints: MidiEndpoint[] = []
  const inputStates = new Map<string, SurfaceInputState>()
  let learning:
    | {
        unitId: string
        action: SurfaceAction
        resolve: (binding: LearnedBinding) => void
        reject: (error: Error) => void
        timer: NodeJS.Timeout
      }
    | null = null

  const finishLearn = (
    control: string,
    action: SurfaceAction,
    unitId: string,
  ): void => {
    if (!learning) return
    const mode = manager.current.mode
    const key = `${unitId}.${control}`
    const previous = mode.bindings[key]
    mode.bindings[key] = action
    try {
      persist?.(system)
    } catch (error) {
      if (previous) mode.bindings[key] = previous
      else delete mode.bindings[key]
      learning.reject(
        error instanceof Error ? error : new Error(String(error)),
      )
      clearTimeout(learning.timer)
      learning = null
      return
    }
    const pending = learning
    learning = null
    clearTimeout(pending.timer)
    pending.resolve({ control, modeId: mode.id })
  }

  for (const unit of system.units) {
    try {
      const endpoint =
        unit.transport === 'ws-bridge'
          ? createWsBridgeEndpoint(unit)
          : unit.transport === 'rtp'
            ? createRtpMidiEndpoint(unit)
            : null
      if (!endpoint) {
        log(
          'warn',
          `surfaces: ${unit.id} uses ${unit.transport}; no endpoint is wired yet`,
        )
        continue
      }
      links.push({ unit, endpoint })
      endpoints.push(endpoint)
    } catch (error) {
      log(
        'warn',
        `surfaces: ${unit.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  if (links.length === 0) {
    throw new Error('no supported surface transports configured')
  }

  const manager = new SurfaceModeManager(system, profiles)
  const engine = new SurfaceEngine({
    layout: manager.current,
    links,
    console: new ProxySurfaceConsole(proxy, 'operator', (message) =>
      log('warn', `surfaces: ${message}`),
    ),
    onModeRequest(modeId) {
      try {
        const state = manager.activate(modeId)
        log('info', `surfaces: mode ${state.modeId}`)
      } catch (error) {
        log(
          'warn',
          `surfaces: could not activate ${modeId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    },
    onAction(unitId, control, target) {
      if (control === 'send-failed' || control === 'connection-lost') {
        log('warn', `surfaces: ${unitId} ${control}${target ? `: ${target}` : ''}`)
      }
    },
    onInput(unitId, event) {
      if (learning && learning.unitId === unitId) {
        if (event.type === 'button' && event.pressed) {
          const control =
            event.index === undefined
              ? event.control
              : `${event.control}-${event.index + 1}`
          finishLearn(control, learning.action, unitId)
        } else if (event.type === 'note' && event.pressed) {
          finishLearn(
            `note:${event.channel}:${event.note}`,
            learning.action,
            unitId,
          )
        }
      }

      const state = inputStates.get(unitId) ?? {
        unitId,
        at: 0,
        faders: Array.from({ length: 8 }, () => null),
        encoders: Array.from({ length: 8 }, () => null),
        buttons: {},
        last: null,
      }
      applyInput(state, event)
      inputStates.set(unitId, state)
    },
  })

  manager.attach(engine)
  await engine.start()
  log(
    'info',
    `surfaces: ${links.length} controller(s) connected in mode ${manager.modeId}`,
  )

  return {
    status() {
      return {
        modeId: manager.modeId,
        modes: system.modes.map((mode) => ({ id: mode.id, name: mode.name })),
        state: manager.state(),
        units: system.units.map((unit) => ({
          id: unit.id,
          model: unit.model,
          transport: unit.transport,
          connected:
            endpoints.find((endpoint) => endpoint.id === unit.id)?.isOpen() ??
            false,
        })),
        inputs: Object.fromEntries(inputStates),
      }
    },
    learn(unitId, action, timeoutMs = 15000) {
      if (learning) {
        clearTimeout(learning.timer)
        learning.reject(new Error('another learn request is already pending'))
        learning = null
      }
      return new Promise<LearnedBinding>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!learning) return
          learning = null
          reject(new Error(`no button press received from ${unitId}`))
        }, timeoutMs)
        learning = { unitId, action, resolve, reject, timer }
      })
    },
    setMode(modeId) {
      return {
        modeId: manager.activate(modeId).modeId,
        modes: system.modes.map((mode) => ({ id: mode.id, name: mode.name })),
        state: manager.state(),
        units: system.units.map((unit) => ({
          id: unit.id,
          model: unit.model,
          transport: unit.transport,
          connected:
            endpoints.find((endpoint) => endpoint.id === unit.id)?.isOpen() ??
            false,
        })),
        inputs: Object.fromEntries(inputStates),
      }
    },
    stop() {
      engine.stop()
      log('info', 'surfaces: stopped')
    },
  }
}


function applyInput(state: SurfaceInputState, event: McuEvent): void {
  state.at = Date.now()

  if (event.type === 'fader') {
    state.faders[event.index] = event.value
    state.last = {
      type: 'fader',
      label: `Fader ${event.index + 1}`,
      value: `${Math.round(event.value * 100)}%`,
    }
    return
  }

  if (event.type === 'encoder') {
    state.encoders[event.index] = event.delta
    state.last = {
      type: 'encoder',
      label: `Encoder ${event.index + 1}`,
      value: event.delta > 0 ? `+${event.delta}` : String(event.delta),
    }
    return
  }

  if (event.type === 'button') {
    const key =
      event.index === undefined
        ? event.control
        : `${event.control}-${event.index + 1}`
    state.buttons[key] = event.pressed
    state.last = {
      type: 'button',
      label: key,
      value: event.pressed ? 'on' : 'off',
    }
    return
  }

  if (event.type === 'touch') {
    const key = `touch-${event.index + 1}`
    state.buttons[key] = event.touched
    state.last = {
      type: 'touch',
      label: key,
      value: event.touched ? 'touched' : 'released',
    }
    return
  }

  if (event.type === 'note') {
    const key = `note:${event.channel}:${event.note}`
    state.buttons[key] = event.pressed
    state.last = {
      type: 'note',
      label: key,
      value: event.pressed ? String(event.velocity) : 'off',
    }
  }
}
