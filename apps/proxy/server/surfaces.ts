import {
  profileFor,
  type SurfaceRuntimeState,
  type SurfaceSystemConfig,
} from '../../../packages/core/surfaces.ts'
import type { LogLevel } from './config.ts'
import type { XRemoteProxy } from './proxy.ts'
import { SurfaceEngine } from '../../surfaces/server/engine.ts'
import { SurfaceModeManager } from '../../surfaces/server/manager.ts'
import { ProxySurfaceConsole } from '../../surfaces/server/proxy-console.ts'
import { createWsBridgeEndpoint } from '../../surfaces/server/ws-bridge.ts'
import type { LayoutProfiles } from '../../surfaces/server/layout.ts'
import type { MidiEndpoint } from '../../surfaces/server/transport.ts'

export interface SurfaceUnitStatus {
  id: string
  model: string
  transport: string
  connected: boolean
}

export interface SurfacesStatus {
  modeId: string
  state: SurfaceRuntimeState
  units: SurfaceUnitStatus[]
}

export interface SurfacesRuntime {
  status(): SurfacesStatus
  setMode(modeId: string): SurfacesStatus
  stop(): void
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
): Promise<SurfacesRuntime> {
  const profiles: LayoutProfiles = {}
  for (const unit of system.units) {
    profiles[unit.id] = profileFor(unit.model)
  }

  const links: { unit: SurfaceSystemConfig['units'][number]; endpoint: MidiEndpoint }[] = []
  const endpoints: MidiEndpoint[] = []

  for (const unit of system.units) {
    if (unit.transport !== 'ws-bridge') {
      log(
        'warn',
        `surfaces: ${unit.id} uses ${unit.transport}; only ws-bridge is wired so far`,
      )
      continue
    }
    try {
      const endpoint = createWsBridgeEndpoint(unit)
      if (!endpoint) continue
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
        state: manager.state(),
        units: system.units.map((unit) => ({
          id: unit.id,
          model: unit.model,
          transport: unit.transport,
          connected:
            endpoints.find((endpoint) => endpoint.id === unit.id)?.isOpen() ??
            false,
        })),
      }
    },
    setMode(modeId) {
      return {
        modeId: manager.activate(modeId).modeId,
        state: manager.state(),
        units: system.units.map((unit) => ({
          id: unit.id,
          model: unit.model,
          transport: unit.transport,
          connected:
            endpoints.find((endpoint) => endpoint.id === unit.id)?.isOpen() ??
            false,
        })),
      }
    },
    stop() {
      engine.stop()
      log('info', 'surfaces: stopped')
    },
  }
}
