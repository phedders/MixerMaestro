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

interface LiveSurfaceStatus {
  configured: boolean
  modeId?: string
  units: {
    id: string
    model: string
    transport: string
    connected: boolean
  }[]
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
              controllers. Controller profiles and the engine are implemented;
              transport endpoints and learning are the next phase.
            </p>
          </div>
          <span class="srf-pill"><i></i>engine ready</span>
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
            <li><strong>Transports</strong> — internal RTP-MIDI and external rtpmidid/ALSA, with USB via ALSA/PipeWire/JACK.</li>
            <li><strong>MIDI learn</strong> — map generic CC/note controllers and save BCF2000/BCR2000 presets.</li>
            <li><strong>Binding editor</strong> — drag channels/groups into each unit’s eight slots, learn physical buttons, save presets.</li>
            <li><strong>Master behaviour</strong> — full X-TOUCH bank master, DCA master and selected-channel strip.</li>
            <li><strong>Access</strong> — surface grants from local roles and service-maestro assertions.</li>
          </ol>
        </section>
      </main>
    </div>`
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
}

void load()
setInterval(() => void load(), 5000)
