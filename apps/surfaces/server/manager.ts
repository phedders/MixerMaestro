import type {
  SurfaceModeConfig,
  SurfaceRuntimeState,
  SurfaceSystemConfig,
} from '../../../packages/core/surfaces.ts'
import type { SurfaceEngine } from './engine.ts'
import {
  SurfaceLayout,
  validateMode,
  type LayoutProfiles,
} from './layout.ts'

/**
 * Owns the currently active mode and performs quick switches. The engine is
 * attached after construction so the manager can also be used by the API
 * without a live MIDI transport.
 */
export class SurfaceModeManager {
  private readonly profiles: LayoutProfiles
  private readonly modes = new Map<string, SurfaceModeConfig>()
  private layout: SurfaceLayout
  private engine: SurfaceEngine | null = null

  constructor(system: SurfaceSystemConfig, profiles: LayoutProfiles) {
    this.profiles = profiles

    for (const mode of system.modes) {
      const errors = validateMode(mode, profiles)
      if (errors.length > 0) {
        throw new Error(
          `invalid surface mode "${mode.id}": ${errors.join('; ')}`,
        )
      }
      this.modes.set(mode.id, mode)
    }

    const initial = this.resolveInitialMode(system)
    this.layout = new SurfaceLayout(initial, profiles)
  }

  attach(engine: SurfaceEngine): void {
    this.engine = engine
    engine.setLayout(this.layout)
  }

  get current(): SurfaceLayout {
    return this.layout
  }

  get modeId(): string {
    return this.layout.mode.id
  }

  modesList(): SurfaceModeConfig[] {
    return [...this.modes.values()]
  }

  /** Activate a mode, preserving offsets where the mode asks for it. */
  activate(modeId: string): SurfaceRuntimeState {
    if (modeId === this.layout.mode.id) return this.layout.state()
    const mode = this.modes.get(modeId)
    if (!mode) throw new Error(`unknown surface mode: ${modeId}`)

    const next = new SurfaceLayout(mode, this.profiles, this.layout.state())
    this.layout = next
    this.engine?.setLayout(next)
    return next.state()
  }

  state(): SurfaceRuntimeState {
    return this.layout.state()
  }

  /**
   * External automation can drive the same actions as a physical button:
   * bank steps, layer changes, master-target changes or mode activation.
   */
  action(
    action: Parameters<SurfaceLayout['apply']>[0],
  ): { changed: boolean; state: SurfaceRuntimeState } {
    if (action.action === 'mode.activate') {
      const state = this.activate(action.mode)
      return { changed: true, state }
    }
    const result = this.layout.apply(action)
    return { changed: result.changed, state: this.layout.state() }
  }

  private resolveInitialMode(system: SurfaceSystemConfig): SurfaceModeConfig {
    const wanted = system.defaultMode
    if (wanted) {
      const found = this.modes.get(wanted)
      if (!found) throw new Error(`unknown default surface mode: ${wanted}`)
      return found
    }
    const first = this.modes.values().next().value
    if (!first) throw new Error('no surface modes configured')
    return first
  }
}
