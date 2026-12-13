import '../../../packages/ui/base.css'
import './ui.css'
import {
  SURFACE_PROFILES,
  type SurfaceModel,
} from '../../../packages/core/surfaces.ts'

interface Status {
  state: string
  mode: string
  identity: { name: string; model: string } | null
}

interface SurfaceInputState {
  unitId: string
  at: number
  faders: Array<number | null>
  encoders: Array<number | null>
  buttons: Record<string, boolean>
  last: { type: string; label: string; value?: string } | null
}

interface LiveSurfaceStatus {
  configured: boolean
  modeId?: string
  units: {
    id: string
    model: string
    transport: string
    connected: boolean
  }[]
  inputs?: Record<string, SurfaceInputState>
}

interface Mode {
  id: string
  name: string
  description: string
  units: string
}

interface DeviceCard {
  model: SurfaceModel
  description: string
}

const DEVICES: DeviceCard[] = [
  {
    model: 'xtouch',
    description:
      'Full X-TOUCH in MCU mode: 8 channel faders plus master, encoders, transport and colour scribbles.',
  },
  {
    model: 'extender',
    description:
      'Fader/encoder extension only. No bank or transport section; the master or web UI pages it.',
  },
  {
    model: 'bcf2000',
    description:
      '8 motor faders and 8 encoders. MCU or Baby HUI emulation; no scribble strips.',
  },
  {
    model: 'bcr2000',
    description:
      'Encoder-only bank. Relative encoders move the selected faders; no motor-fader feedback is sent.',
  },
  {
    model: 'mcu',
    description:
      'Generic Mackie Control Universal: 8+1 faders, encoders, transport, scribble text.',
  },
  {
    model: 'hui',
    description:
      'Mackie HUI / Baby HUI / MUI mode: 8 faders, V-pots and the HUI-compatible note layout.',
  },
  {
    model: 'generic-midi',
    description:
      'CC7 faders, relative V-pot CC16–23 and note buttons; useful for class-compliant MIDI controllers.',
  },
  {
    model: 'generic',
    description:
      'Minimal 8-fader MCU surface with no bank/transport buttons or display feedback.',
  },
  {
    model: 'smc-mixer',
    description:
      'M-VAVE SMC-Mixer in DAW/Mackie mode: 8 non-motorised faders, 8 relative encoders, 43 backlit buttons over USB or Bluetooth MIDI.',
  },
]

const MODES: Mode[] = [
  {
    id: '16ch-dca',
    name: '16ch + DCA master',
    description:
      'Two extenders form a 16-channel bank. The full X-TOUCH pages DCAs and its transport buttons page the extenders.',
    units: '2 × EXTENDER + X-TOUCH',
  },
  {
    id: 'wide-24',
    name: 'Wide 24',
    description:
      'All three units form one 24-channel surface with a single bank action.',
    units: '3 × 8 faders',
  },
  {
    id: 'monitor-split',
    name: 'Monitor split',
    description:
      'Custom vocal list on extender 1, monitor buses on extender 2, DCAs on the full X-TOUCH.',
    units: 'independent banks',
  },
]

function appHref(id: 'main' | 'mixer' | 'flows' | 'proxy' | 'surfaces'): string {
  if (import.meta.env.DEV) return id === 'main' ? '/main.html' : id === 'flows' ? '/' : `/${id}.html`
  return id === 'main' ? '/' : `/${id}/`
}

const root = document.getElementById('surfaces-root')!
let status: Status | null = null
let liveSurfaces: LiveSurfaceStatus | null = null
let monitorVisible = false
let monitorDismissed = false
let lastInputAt = 0
let monitorInitialised = false

function render(): void {
  const embed = new URLSearchParams(window.location.search).get('embed') === '1'
  root.innerHTML = `
    <div class="srf-page${embed ? ' is-embedded' : ''}">
      <header class="srf-top">
        <a class="srf-brand" href="${appHref('main')}">
          <span class="srf-mark"><i></i><i></i><i></i></span>
          <span><strong>Mixer Maestro</strong><small>Surfaces</small></span>
        </a>
        <nav>
          <a href="${appHref('main')}">Main</a>
          <a href="${appHref('mixer')}">Mixer</a>
          <a href="${appHref('flows')}">Flows</a>
          <a href="${appHref('proxy')}">Proxy</a>
        </nav>
      </header>

      <main class="srf-main">
        <section class="srf-head">
          <div>
            <p class="srf-eyebrow">MIDI control surfaces</p>
            <h1>Surfaces</h1>
            <p>
              Bank groups, split layouts and per-button bindings for X-TOUCH,
              BCF2000, BCR2000, Mackie Control, HUI/MUI and generic MIDI
              controllers. Profiles, engine and the av-ws-bridge transport are
              implemented; native RTP/ALSA and learning are next.
            </p>
          </div>
          <div class="srf-head-actions">
            <span class="srf-pill"><i></i>engine ready</span>
            <button type="button" class="srf-monitor-button" data-monitor-toggle>
              Controller inputs
            </button>
          </div>
        </section>

        <section class="srf-stats">
          <div><span>Desk</span><strong>${status?.identity?.name ?? '—'}</strong></div>
          <div><span>Link</span><strong>${status?.state ?? '—'}</strong></div>
          <div><span>Controllers</span><strong>${
            liveSurfaces?.units.filter((unit) => unit.connected).length ?? 0
          } connected</strong></div>
          <div><span>Mode</span><strong>${liveSurfaces?.modeId ?? 'not configured'}</strong></div>
        </section>

        ${
          liveSurfaces?.configured
            ? `<section class="srf-panel">
                <div class="srf-panel-head"><h2>Active units</h2><span>${liveSurfaces.units.length} configured</span></div>
                <div class="srf-desk-list">
                  ${liveSurfaces.units
                    .map(
                      (unit) => `<div class="srf-desk">
                        <div><strong>${unit.id}</strong><span>${unit.model} · ${unit.transport}</span></div>
                        <span class="srf-pill ${unit.connected ? '' : 'is-offline'}"><i></i>${unit.connected ? 'connected' : 'offline'}</span>
                      </div>`,
                    )
                    .join('')}
                </div>
              </section>`
            : ''
        }

        <section class="srf-modes">
          ${MODES.map((mode) => `
            <article class="srf-mode">
              <span class="srf-mode-id">${mode.id}</span>
              <h2>${mode.name}</h2>
              <p>${mode.description}</p>
              <footer>${mode.units}</footer>
            </article>`).join('')}
        </section>

        <section class="srf-panel">
          <div class="srf-panel-head"><h2>Supported controllers</h2><span>${DEVICES.length} profiles</span></div>
          <div class="srf-device-grid">
            ${DEVICES.map(({ model, description }) => {
              const profile = SURFACE_PROFILES[model]
              const faders = profile.faders === 0
                ? 'encoders only'
                : `${profile.channelFaders} + ${profile.masterFader ? '1 master' : '0 master'}`
              return `
                <article class="srf-device">
                  <div class="srf-device-top">
                    <span class="srf-device-model">${model}</span>
                    <span class="srf-device-protocol">${profile.protocol.toUpperCase()}</span>
                  </div>
                  <h3>${profile.label}</h3>
                  <p>${description}</p>
                  <footer>
                    <span>${faders}</span>
                    <span>${profile.encoders} encoders</span>
                    <span>${profile.scribbles ? 'scribble' : 'no display'}</span>
                  </footer>
                </article>`
            }).join('')}
          </div>
        </section>

        <section class="srf-panel">
          <div class="srf-panel-head"><h2>Roadmap</h2><span>Next</span></div>
          <ol class="srf-roadmap">
            <li><strong>Transports</strong> — av-ws-bridge is live; add native RTP-MIDI and ALSA/PipeWire.</li>
            <li><strong>MIDI learn</strong> — map generic CC/note controllers and save BCF2000/BCR2000 presets.</li>
            <li><strong>Binding editor</strong> — drag channels/groups into each unit’s eight slots, learn physical buttons, save presets.</li>
            <li><strong>Master behaviour</strong> — full X-TOUCH bank master, DCA master and selected-channel strip.</li>
            <li><strong>Access</strong> — surface grants from local roles and service-maestro assertions.</li>
          </ol>
        </section>
      </main>
    </div>`
}


root.addEventListener('click', (event) => {
  const target = event.target as Element | null
  if (target?.closest('[data-monitor-toggle]')) {
    monitorVisible = !monitorVisible
    monitorDismissed = !monitorVisible
    renderMonitor()
  }
  if (target?.closest('[data-monitor-close]')) {
    monitorVisible = false
    monitorDismissed = true
    renderMonitor()
  }
})

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

function ensureMonitor(): HTMLElement {
  const existing = document.getElementById('surface-input-monitor')
  if (existing) return existing
  const monitor = document.createElement('section')
  monitor.id = 'surface-input-monitor'
  monitor.className = 'srf-monitor'
  monitor.hidden = true
  document.body.append(monitor)
  return monitor
}

function renderMonitor(): void {
  const monitor = ensureMonitor()
  monitor.hidden = !monitorVisible
  if (!monitorVisible) return

  const units = liveSurfaces?.units ?? []
  const controls: Array<[string, string]> = [
    ['select', 'SEL'],
    ['rec', 'REC'],
    ['solo', 'SOLO'],
    ['mute', 'MUTE'],
  ]

  monitor.innerHTML = `
    <header>
      <div>
        <p class="srf-eyebrow">Controller inputs</p>
        <strong>${units.length ? 'Live monitor' : 'No controllers configured'}</strong>
      </div>
      <button type="button" data-monitor-close aria-label="Close controller inputs">×</button>
    </header>
    <div class="srf-monitor-body">
      ${units
        .map((unit) => {
          const state = liveSurfaces?.inputs?.[unit.id]
          const faders = Array.from({ length: 8 }, (_, index) => {
            const value = state?.faders[index] ?? null
            const percent = value === null ? 0 : Math.round(value * 100)
            return `<div class="srf-mon-fader">
              <span>${index + 1}</span>
              <div class="srf-mon-track"><i style="height: ${percent}%"></i></div>
              <b>${value === null ? '—' : `${percent}%`}</b>
            </div>`
          }).join('')

          const buttons = controls
            .map(
              ([key, label]) => `<div class="srf-mon-row">
                <span>${label}</span>
                ${Array.from({ length: 8 }, (_, index) => {
                  const active = state?.buttons[`${key}-${index + 1}`] === true
                  return `<i class="${active ? 'is-on' : ''}">${index + 1}</i>`
                }).join('')}
              </div>`,
            )
            .join('')

          const encoders = Array.from({ length: 8 }, (_, index) => {
            const delta = state?.encoders[index]
            return `<span>E${index + 1}<b>${delta === null || delta === undefined ? '—' : delta > 0 ? `+${delta}` : delta}</b></span>`
          }).join('')

          return `<article class="srf-mon-unit">
            <div class="srf-mon-unit-head">
              <strong>${escapeHtml(unit.id)}</strong>
              <span>${escapeHtml(unit.model)} · ${escapeHtml(unit.transport)}</span>
              <em class="${unit.connected ? 'is-online' : ''}">${unit.connected ? 'connected' : 'offline'}</em>
            </div>
            <div class="srf-mon-faders">${faders}</div>
            <div class="srf-mon-encoders">${encoders}</div>
            <div class="srf-mon-buttons">${buttons}</div>
            <footer>${state?.last ? `${escapeHtml(state.last.label)} · ${escapeHtml(state.last.value ?? '')}` : 'Move a fader or press a button'}</footer>
          </article>`
        })
        .join('')}
    </div>`
}

async function refreshInputs(): Promise<void> {
  try {
    const response = await fetch('/proxy/api/surfaces', { credentials: 'same-origin' })
    if (!response.ok) return
    const data = (await response.json()) as LiveSurfaceStatus
    liveSurfaces = data
    const latest = Math.max(
      0,
      ...Object.values(data.inputs ?? {}).map((state) => state.at),
    )
    if (!monitorInitialised) {
      monitorInitialised = true
      lastInputAt = latest
    } else if (latest > lastInputAt) {
      lastInputAt = latest
      if (!monitorDismissed) monitorVisible = true
    }
    renderMonitor()
  } catch {
    // The 5-second page poll surfaces connection errors.
  }
}

async function load(): Promise<void> {
  try {
    status = await fetch('/proxy/api/status', { credentials: 'same-origin' }).then((response) => {
      if (response.status === 401) {
        window.location.href = '/'
        throw new Error('Not signed in')
      }
      return response.json() as Promise<Status>
    })
    liveSurfaces = await fetch('/proxy/api/surfaces', {
      credentials: 'same-origin',
    })
      .then((response) => (response.ok ? (response.json() as Promise<LiveSurfaceStatus>) : null))
      .catch(() => null)
  } catch {
    status = null
    liveSurfaces = null
  }
  render()
  renderMonitor()
}

void load()
setInterval(() => void load(), 5000)
setInterval(() => void refreshInputs(), 400)
