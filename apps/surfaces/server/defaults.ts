import {
  profileFor,
  type SurfaceModeConfig,
  type SurfaceSystemConfig,
  type SurfaceUnitConfig,
  type SurfaceProfile,
} from '../../../packages/core/surfaces.ts'
import type { LayoutProfiles } from './layout.ts'

export const EXAMPLE_UNITS: SurfaceUnitConfig[] = [
  { id: 'xtouch', model: 'xtouch', label: 'X-TOUCH', transport: 'rtp' },
  { id: 'ext-1', model: 'extender', label: 'Extender 1', transport: 'rtp' },
  { id: 'ext-2', model: 'extender', label: 'Extender 2', transport: 'rtp' },
]

/**
 * These are starting points, not fixed behaviour. Users can edit or replace
 * them in the surface config. They demonstrate the three common shapes:
 * split, linked-wide, and a DCA master with linked extenders.
 */
export const EXAMPLE_MODES: SurfaceModeConfig[] = [
  {
    id: '16ch-dca',
    name: '16ch + DCA master',
    description:
      'Two extenders form a 16-channel bank. The X-TOUCH pages DCAs; its rewind/forward buttons page the extender bank.',
    groups: {
      channels: {
        id: 'channels',
        units: ['ext-1', 'ext-2'],
        layer: 'channels',
        offset: 0,
        stride: 16,
        rememberOffset: true,
      },
      dca: {
        id: 'dca',
        units: ['xtouch'],
        layer: 'dcas',
        offset: 0,
        stride: 8,
        wrap: true,
        rememberOffset: true,
      },
    },
    units: {
      'ext-1': { group: 'channels' },
      'ext-2': { group: 'channels' },
      xtouch: { group: 'dca', masterFader: { kind: 'main', id: 'st' } },
    },
    bindings: {
      'xtouch.bank-left': { action: 'bank.step', group: 'dca', delta: -1 },
      'xtouch.bank-right': { action: 'bank.step', group: 'dca', delta: 1 },
      'xtouch.transport-rewind': {
        action: 'bank.step',
        group: 'channels',
        delta: -1,
      },
      'xtouch.transport-forward': {
        action: 'bank.step',
        group: 'channels',
        delta: 1,
      },
      'xtouch.f1': { action: 'mode.activate', mode: 'wide-24' },
      'xtouch.f2': { action: 'mode.activate', mode: 'monitor-split' },
    },
  },
  {
    id: 'wide-24',
    name: 'Wide 24',
    description: 'All three units form one 24-channel surface.',
    groups: {
      channels: {
        id: 'channels',
        units: ['xtouch', 'ext-1', 'ext-2'],
        layer: 'channels',
        offset: 0,
        stride: 24,
        rememberOffset: true,
      },
    },
    units: {
      xtouch: { group: 'channels', masterFader: { kind: 'main', id: 'st' } },
      'ext-1': { group: 'channels' },
      'ext-2': { group: 'channels' },
    },
    bindings: {
      'xtouch.bank-left': { action: 'bank.step', group: 'channels', delta: -1 },
      'xtouch.bank-right': { action: 'bank.step', group: 'channels', delta: 1 },
      'xtouch.f1': { action: 'mode.activate', mode: '16ch-dca' },
      'xtouch.f2': { action: 'mode.activate', mode: 'monitor-split' },
    },
  },
  {
    id: 'monitor-split',
    name: 'Monitor split',
    description:
      'Extender 1 holds a custom vocal list; extender 2 pages monitor buses. The X-TOUCH stays on DCAs.',
    groups: {
      vocals: {
        id: 'vocals',
        units: ['ext-1'],
        layer: 'custom',
        offset: 0,
        stride: 8,
        rememberOffset: true,
        items: [
          { kind: 'channel', id: 17 },
          { kind: 'channel', id: 18 },
          { kind: 'channel', id: 19 },
          { kind: 'channel', id: 20 },
          { kind: 'channel', id: 25 },
          { kind: 'channel', id: 26 },
          { kind: 'channel', id: 27 },
          { kind: 'channel', id: 28 },
          { kind: 'channel', id: 21 },
          { kind: 'channel', id: 22 },
          { kind: 'channel', id: 23 },
          { kind: 'channel', id: 24 },
        ],
      },
      monitors: {
        id: 'monitors',
        units: ['ext-2'],
        layer: 'buses',
        offset: 0,
        stride: 8,
        rememberOffset: true,
      },
      dca: {
        id: 'dca',
        units: ['xtouch'],
        layer: 'dcas',
        offset: 0,
        stride: 8,
        wrap: true,
      },
    },
    units: {
      'ext-1': { group: 'vocals' },
      'ext-2': { group: 'monitors' },
      xtouch: { group: 'dca', masterFader: { kind: 'selected' } },
    },
    bindings: {
      'xtouch.transport-rewind': { action: 'bank.step', group: 'vocals', delta: -1 },
      'xtouch.transport-forward': { action: 'bank.step', group: 'vocals', delta: 1 },
      'xtouch.channel-left': { action: 'bank.step', group: 'monitors', delta: -1 },
      'xtouch.channel-right': { action: 'bank.step', group: 'monitors', delta: 1 },
      'xtouch.f1': { action: 'mode.activate', mode: '16ch-dca' },
      'xtouch.f2': { action: 'mode.activate', mode: 'wide-24' },
    },
  },
]

export const EXAMPLE_SYSTEM: SurfaceSystemConfig = {
  units: EXAMPLE_UNITS,
  modes: EXAMPLE_MODES,
  defaultMode: '16ch-dca',
}

export function profilesForUnits(
  units: SurfaceUnitConfig[],
): LayoutProfiles {
  const profiles: Record<string, SurfaceProfile> = {}
  for (const unit of units) profiles[unit.id] = profileFor(unit.model)
  return profiles
}
