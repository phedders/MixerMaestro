import {
  LAYER_SIZE,
  layerTarget,
  slotAddresses,
  type BankGroupConfig,
  type MasterTarget,
  type SurfaceAction,
  type SurfaceLayer,
  type SurfaceModeConfig,
  type SurfaceProfile,
  type SurfaceRuntimeState,
  type SlotTarget,
  type SlotView,
} from '../../../packages/core/surfaces.ts'

export interface LayoutProfiles {
  [unitId: string]: SurfaceProfile
}

export interface ApplyActionResult {
  changed: boolean
  activateMode?: string
  reason?: string
}

/**
 * Runtime instance of one mode. Group offsets/layers are mutable; the mode
 * configuration itself is immutable.
 */
export class SurfaceLayout {
  readonly mode: SurfaceModeConfig

  private readonly profiles: LayoutProfiles
  private readonly groups = new Map<
    string,
    { offset: number; layer: SurfaceLayer }
  >()
  private selected: SlotTarget | undefined
  private master: MasterTarget | undefined

  constructor(
    mode: SurfaceModeConfig,
    profiles: LayoutProfiles,
    previous?: SurfaceRuntimeState,
  ) {
    this.mode = mode
    this.profiles = profiles

    const errors = validateMode(mode, profiles)
    if (errors.length > 0) {
      throw new Error(`invalid surface mode "${mode.id}": ${errors.join('; ')}`)
    }

    for (const [groupId, config] of Object.entries(mode.groups)) {
      const preserved = config.rememberOffset ? previous?.groups[groupId] : undefined
      const layer = config.layer
      const offset = clampOffset(
        preserved?.offset ?? config.offset ?? 0,
        groupTotal(config) - groupWidth(config, profiles),
      )
      this.groups.set(groupId, { offset, layer })
    }

    this.master =
      findMaster(mode) ?? (previous?.master as MasterTarget | undefined)
    if (previous?.selected && previous.selected.kind !== 'empty') {
      this.selected = previous.selected
    }
  }

  state(): SurfaceRuntimeState {
    const groups: SurfaceRuntimeState['groups'] = {}
    for (const [id, state] of this.groups) {
      groups[id] = { offset: state.offset, layer: state.layer }
    }
    return {
      modeId: this.mode.id,
      groups,
      ...(this.selected ? { selected: this.selected } : {}),
      ...(this.master ? { master: this.master } : {}),
    }
  }

  groupConfig(groupId: string): BankGroupConfig | undefined {
    return this.mode.groups[groupId]
  }

  groupWidth(groupId: string): number {
    const config = this.mode.groups[groupId]
    return config ? groupWidth(config, this.profiles) : 0
  }

  groupState(groupId: string): { offset: number; layer: SurfaceLayer } | undefined {
    const state = this.groups.get(groupId)
    return state ? { ...state } : undefined
  }

  maxOffset(groupId: string): number {
    const config = this.mode.groups[groupId]
    if (!config) return 0
    return Math.max(0, groupTotal(config) - groupWidth(config, this.profiles))
  }

  stride(groupId: string): number {
    const config = this.mode.groups[groupId]
    if (!config) return 1
    return Math.max(1, config.stride ?? groupWidth(config, this.profiles))
  }

  unitGroup(unitId: string): string | undefined {
    return this.mode.units[unitId]?.group
  }

  unitSlots(unitId: string): SlotView[] {
    const groupId = this.unitGroup(unitId)
    if (!groupId) return []
    const config = this.mode.groups[groupId]
    const state = this.groups.get(groupId)
    const profile = this.profiles[unitId]
    if (!config || !state || !profile) return []

    const start = unitStart(config, this.profiles, unitId)
    if (start === null) return []

    const slots: SlotView[] = []
    for (let index = 0; index < profile.channelFaders; index += 1) {
      const globalIndex = state.offset + start + index
      const target = targetAt(config, globalIndex, state.layer)
      slots.push({
        unitId,
        index,
        groupId,
        target,
        addresses: slotAddresses(target),
      })
    }
    return slots
  }

  slotFor(unitId: string, index: number): SlotView | null {
    const groupId = this.unitGroup(unitId)
    if (!groupId) return null
    const config = this.mode.groups[groupId]
    const state = this.groups.get(groupId)
    const profile = this.profiles[unitId]
    if (!config || !state || !profile) return null
    if (index < 0 || index >= profile.channelFaders) return null

    const start = unitStart(config, this.profiles, unitId)
    if (start === null) return null
    const target = targetAt(config, state.offset + start + index, state.layer)
    return {
      unitId,
      index,
      groupId,
      target,
      addresses: slotAddresses(target),
    }
  }

  selectedTarget(): SlotTarget | undefined {
    return this.selected
  }

  select(unitId: string, index: number): SlotTarget | null {
    const slot = this.slotFor(unitId, index)
    if (!slot || slot.target.kind === 'empty') return null
    this.selected = slot.target
    return slot.target
  }

  masterTarget(): MasterTarget {
    if (this.master?.kind === 'selected') {
      return this.selected ?? { kind: 'selected' }
    }
    return this.master ?? { kind: 'none' }
  }

  setMasterTarget(target: MasterTarget): void {
    this.master = target
  }

  step(groupId: string, delta: number): boolean {
    const config = this.mode.groups[groupId]
    const state = this.groups.get(groupId)
    if (!config || !state || delta === 0) return false

    const stride = this.stride(groupId)
    const max = this.maxOffset(groupId)
    const current = state.offset

    let next: number
    if (config.wrap) {
      const pages = Math.floor(max / stride) + 1
      const page = Math.floor(current / stride)
      const wrapped = ((page + delta) % pages + pages) % pages
      next = Math.min(wrapped * stride, max)
    } else {
      next = Math.max(0, Math.min(max, current + delta * stride))
    }

    if (next === current) return false
    state.offset = next
    return true
  }

  goto(groupId: string, bank: number): boolean {
    const state = this.groups.get(groupId)
    if (!state) return false
    const stride = this.stride(groupId)
    const max = this.maxOffset(groupId)
    const next = Math.max(0, Math.min(max, Math.max(0, bank) * stride))
    if (next === state.offset) return false
    state.offset = next
    return true
  }

  setLayer(groupId: string, layer: SurfaceLayer): boolean {
    const state = this.groups.get(groupId)
    if (!state || state.layer === layer) return false
    state.layer = layer
    state.offset = 0
    return true
  }

  stepLayer(groupId: string, delta: number): boolean {
    const config = this.mode.groups[groupId]
    const state = this.groups.get(groupId)
    if (!config || !state || delta === 0) return false
    const layers = config.layers?.length ? config.layers : [config.layer]
    if (layers.length < 2) return false
    const current = Math.max(0, layers.indexOf(state.layer))
    let next = current + delta
    if (config.wrap) {
      next = ((next % layers.length) + layers.length) % layers.length
    } else {
      next = Math.max(0, Math.min(layers.length - 1, next))
    }
    if (next === current) return false
    state.layer = layers[next]
    state.offset = 0
    return true
  }

  binding(unitId: string, control: string): SurfaceAction | undefined {
    return this.mode.bindings[`${unitId}.${control}`]
  }

  apply(action: SurfaceAction): ApplyActionResult {
    switch (action.action) {
      case 'bank.step':
        return { changed: this.step(action.group, action.delta) }
      case 'bank.goto':
        return { changed: this.goto(action.group, action.bank) }
      case 'layer.set':
        return { changed: this.setLayer(action.group, action.layer) }
      case 'layer.step':
        return { changed: this.stepLayer(action.group, action.delta) }
      case 'master.target':
        this.setMasterTarget(action.target)
        return { changed: true }
      case 'mode.activate':
        return {
          changed: false,
          activateMode: action.mode,
          reason: 'mode activation is handled by the surface manager',
        }
      case 'none':
        return { changed: false }
    }
  }
}

export function validateMode(
  mode: SurfaceModeConfig,
  profiles: LayoutProfiles,
): string[] {
  const errors: string[] = []
  const assigned = new Set<string>()

  for (const [groupId, group] of Object.entries(mode.groups)) {
    if (group.units.length === 0) errors.push(`group ${groupId} has no units`)
    if (group.layer === 'custom' && !group.items) {
      errors.push(`group ${groupId} uses custom layer without items`)
    }
    for (const layer of group.layers ?? []) {
      if (!['channels', 'buses', 'matrices', 'dcas', 'mains', 'custom'].includes(layer)) {
        errors.push(`group ${groupId} has an unknown layer ${layer}`)
      }
      if (layer === 'custom' && !group.items) {
        errors.push(`group ${groupId} uses custom layer without items`)
      }
    }
    for (const unitId of group.units) {
      if (!profiles[unitId]) {
        errors.push(`group ${groupId} references unknown unit ${unitId}`)
        continue
      }
      if (assigned.has(unitId)) {
        errors.push(`unit ${unitId} belongs to more than one bank group`)
      }
      assigned.add(unitId)
      if (mode.units[unitId]?.group !== groupId) {
        errors.push(
          `unit ${unitId} is listed in group ${groupId} but its mode entry does not point there`,
        )
      }
    }
  }

  for (const [unitId, unit] of Object.entries(mode.units)) {
    if (unit.group && !mode.groups[unit.group]) {
      errors.push(`unit ${unitId} references unknown group ${unit.group}`)
    }
    if (unit.masterFader && !profiles[unitId]?.masterFader) {
      errors.push(`unit ${unitId} has a masterFader target but no master fader`)
    }
  }

  for (const key of Object.keys(mode.bindings)) {
    const separator = key.indexOf('.')
    if (separator <= 0) {
      errors.push(`binding ${key} must look like unit.control`)
      continue
    }
    const unitId = key.slice(0, separator)
    if (!profiles[unitId]) errors.push(`binding ${key} references unknown unit ${unitId}`)
  }

  return errors
}

export function findMaster(mode: SurfaceModeConfig): MasterTarget | undefined {
  for (const unit of Object.values(mode.units)) {
    if (unit.masterFader) return unit.masterFader
  }
  return undefined
}

function unitStart(
  group: BankGroupConfig,
  profiles: LayoutProfiles,
  unitId: string,
): number | null {
  let offset = 0
  for (const id of group.units) {
    if (id === unitId) return offset
    const profile = profiles[id]
    if (!profile) return null
    offset += profile.channelFaders
  }
  return null
}

function groupWidth(group: BankGroupConfig, profiles: LayoutProfiles): number {
  let width = 0
  for (const unitId of group.units) {
    width += profiles[unitId]?.channelFaders ?? 0
  }
  return width
}

function groupTotal(group: BankGroupConfig): number {
  if (group.layer === 'custom') return group.items?.length ?? 0
  return LAYER_SIZE[group.layer]
}

function targetAt(
  group: BankGroupConfig,
  index: number,
  layer: SurfaceLayer,
): SlotTarget {
  if (index < 0) return { kind: 'empty' }
  if (layer === 'custom') {
    return group.items?.[index] ?? { kind: 'empty' }
  }
  return layerTarget(layer, index)
}

function clampOffset(offset: number, max: number): number {
  if (!Number.isFinite(offset)) return 0
  return Math.max(0, Math.min(Math.max(0, max), Math.floor(offset)))
}
