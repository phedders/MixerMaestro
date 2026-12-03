import '../../../packages/ui/base.css'
import './ui.css'

interface Status {
  state: string
  mode: string
  identity: { name: string; model: string } | null
}

interface Mode {
  id: string
  name: string
  description: string
  units: string
}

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
            <p class="srf-eyebrow">MCU control surfaces</p>
            <h1>Surfaces</h1>
            <p>
              Bank groups, split layouts and per-button bindings for X-TOUCH and
              X-TOUCH EXTENDER units. The MCU engine and mode resolver are
              implemented; transports and the binding editor are the next phase.
            </p>
          </div>
          <span class="srf-pill"><i></i>engine ready</span>
        </section>

        <section class="srf-stats">
          <div><span>Desk</span><strong>${status?.identity?.name ?? '—'}</strong></div>
          <div><span>Link</span><strong>${status?.state ?? '—'}</strong></div>
          <div><span>Transports</span><strong>RTP / ALSA next</strong></div>
          <div><span>Modes</span><strong>${MODES.length}</strong></div>
        </section>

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
          <div class="srf-panel-head"><h2>Roadmap</h2><span>Next</span></div>
          <ol class="srf-roadmap">
            <li><strong>Transports</strong> — internal RTP-MIDI and external rtpmidid/ALSA, with USB via ALSA/PipeWire/JACK.</li>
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
  } catch {
    status = null
  }
  render()
}

void load()
