import '../../../packages/ui/base.css'
import './ui.css'
import {
  SURFACE_MODELS,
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
  modes?: { id: string; name: string }[]
  units: {
    id: string
    model: string
    transport: string
    connected: boolean
  }[]
  inputs?: Record<string, SurfaceInputState>
}

interface EditableUnit {
  id: string
  model: string
  label?: string
  transport: string
  endpoint?: string
  device?: string
  token?: string
  softTakeover?: boolean
}

interface EditableSurfaces {
  units: EditableUnit[]
  modes: unknown[]
  defaultMode?: string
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
let editorVisible = false
let editorConfig: EditableSurfaces | null = null
let editorError: string | null = null
let helpVisible = false
let learnNotice: string | null = null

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
            <button type="button" class="srf-monitor-button" data-surfaces-config>
              Configure
            </button>
            <button type="button" class="srf-monitor-button" data-help-toggle>
              Help
            </button>
          </div>
        </section>

        <section class="srf-stats">
          <div><span>Desk</span><strong>${status?.identity?.name ?? '—'}</strong></div>
          <div><span>Link</span><strong>${status?.state ?? '—'}</strong></div>
          <div><span>Controllers</span><strong>${
            liveSurfaces?.units.filter((unit) => unit.connected).length ?? 0
          } connected</strong></div>
          <div><span>Mode</span>${
            liveSurfaces?.modes?.length
              ? `<select data-surface-mode>${liveSurfaces.modes
                  .map(
                    (mode) => `<option value="${escapeHtml(mode.id)}" ${mode.id === liveSurfaces?.modeId ? 'selected' : ''}>${escapeHtml(mode.name)}</option>`,
                  )
                  .join('')}</select>`
              : `<strong>${liveSurfaces?.modeId ?? 'not configured'}</strong>`
          }</div>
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
  if (target?.closest('[data-surfaces-config]')) {
    void openEditor()
  }
  if (target?.closest('[data-help-toggle]')) {
    helpVisible = true
    renderHelp()
  }
})

root.addEventListener('change', (event) => {
  const select = (event.target as Element | null)?.closest<HTMLSelectElement>('[data-surface-mode]')
  if (select) void setSurfaceMode(select.value)
})

async function setSurfaceMode(modeId: string): Promise<void> {
  try {
    const response = await fetch('/proxy/api/surfaces/mode', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modeId }),
    })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      throw new Error(body?.error ?? `mode switch failed (${response.status})`)
    }
    await refreshInputs()
    await load()
  } catch (error) {
    console.error(error)
    await load()
  }
}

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



function ensureHelp(): HTMLElement {
  const existing = document.getElementById('surface-help')
  if (existing) return existing
  const help = document.createElement('section')
  help.id = 'surface-help'
  help.className = 'srf-help'
  help.hidden = true
  document.body.append(help)
  help.addEventListener('click', (event) => {
    if ((event.target as Element | null)?.closest('[data-help-close]')) {
      helpVisible = false
      renderHelp()
    }
  })
  return help
}

function renderHelp(): void {
  const help = ensureHelp()
  help.hidden = !helpVisible
  if (!helpVisible) return
  help.innerHTML = `<header>
      <div><p class="srf-eyebrow">Surfaces help</p><strong>Units, modes, banking and bindings</strong></div>
      <button type="button" data-help-close aria-label="Close help">×</button>
    </header>
    <div class="srf-help-body">
      <p class="srf-help-lead">A controller only sends MIDI. Mixer Maestro turns those messages into desk changes through four pieces: a <strong>unit</strong>, a <strong>mode</strong>, a <strong>group</strong> and <strong>bindings</strong>.</p>

      <details open>
        <summary>The four pieces</summary>
        <dl>
          <dt>Unit</dt><dd>One physical controller. It has an id, a model/profile, a transport and an endpoint. Example: <code>smc</code> using the M-VAVE SMC-Mixer profile over <code>ws-bridge</code>.</dd>
          <dt>Mode</dt><dd>A named layout you activate as a whole. It contains groups, which units join which group, and what the buttons do. Only one mode is active at a time.</dd>
          <dt>Group</dt><dd>A banked set of strips, for example "channels" or "monitor buses". Units in the group share its bank position. This is why two 8-fader units can page 16 channels together.</dd>
          <dt>Binding</dt><dd>Maps a physical button to an action, for example <code>smc.bank-right</code> → step the channel group forward.</dd>
        </dl>
      </details>

      <details open>
        <summary>How banking works</summary>
        <p>A group has a <code>layer</code>, an <code>offset</code> and a <code>stride</code>. The layer is what the faders control: <code>channels</code>, <code>buses</code>, <code>matrices</code>, <code>dcas</code>, <code>mains</code> or <code>custom</code>.</p>
        <ul>
          <li><code>offset</code> is the first item in the layer. <code>0</code> starts at channel 1.</li>
          <li><code>stride</code> is how far one bank step moves. An 8-fader unit normally uses <code>stride: 8</code>; two units sharing 16 channels use <code>stride: 16</code>.</li>
          <li><code>bank.step</code> with <code>delta: 1</code> moves forward by one stride. <code>delta: -1</code> moves back.</li>
          <li><code>bank.goto</code> jumps to an absolute bank number.</li>
          <li><code>rememberOffset: true</code> keeps the group's position when you switch modes.</li>
          <li><code>wrap: true</code> wraps from the last bank to the first.</li>
          <li><code>layers</code> is an optional ordered list such as <code>["channels", "buses", "dcas"]</code>. The <code>layer.step</code> action moves through that list, so one pair of buttons can switch bank types.</li>
        </ul>
        <p>Example: one SMC with <code>stride: 8</code> shows channels 1–8, then 9–16, then 17–24 after two bank-right presses. Two extenders in one group with <code>stride: 16</code> show channels 1–16 across both units, then 17–32.</p>
      </details>

      <details>
        <summary>Faders, encoders and the master fader</summary>
        <p>Faders fill the group's slots from left to right. Each unit's <code>channelFaders</code> count comes from its profile. The SMC-Mixer has 8 faders and no motor feedback; X-TOUCH has 8 channel faders plus a ninth master fader.</p>
        <p>A full unit's master fader is configured outside the group:</p>
        <pre><code>"units": {
  "xtouch": {
    "group": "channels",
    "masterFader": { "kind": "main", "id": "st" }
  }
}</code></pre>
        <p>The master can target <code>main</code>, a <code>dca</code>, a <code>bus</code>, a <code>channel</code>, or <code>{ "kind": "selected" }</code> for the currently selected strip.</p>
        <p><strong>Soft takeover</strong> is enabled by default for non-motorised faders. A desk value is not changed until the physical fader comes within about 2% of the current value; then it takes over and follows normally. The latch re-arms after 1.5 seconds without movement, or when the mode changes. Turn it off per unit in Configure if you want immediate jumps.</p>
      </details>

      <details>
        <summary>A complete SMC-Mixer example</summary>
        <pre><code>"surfaces": {
  "units": [
    {
      "id": "smc",
      "model": "smc-mixer",
      "transport": "ws-bridge",
      "endpoint": "ws://127.0.0.1:9123",
      "device": "smc"
    }
  ],
  "modes": [
    {
      "id": "channels",
      "name": "Channels",
      "groups": {
        "channels": {
          "id": "channels",
          "units": ["smc"],
          "layer": "channels",
          "offset": 0,
          "stride": 8,
          "rememberOffset": true
        }
      },
      "units": { "smc": { "group": "channels" } },
      "bindings": {
        "smc.bank-left":      { "action": "bank.step", "group": "channels", "delta": -1 },
        "smc.bank-right":     { "action": "bank.step", "group": "channels", "delta": 1 },
        "smc.channel-left":   { "action": "bank.step", "group": "channels", "delta": -1 },
        "smc.channel-right":  { "action": "bank.step", "group": "channels", "delta": 1 }
      }
    }
  ],
  "defaultMode": "channels"
}</code></pre>
        <p>Open <strong>Configure</strong>, paste the modes JSON, and press <strong>Save and apply</strong>. Move a fader and check the <strong>Controller inputs</strong> popup to confirm the mapping.</p>
      </details>

      <details>
        <summary>Binding names and actions</summary>
        <p>Binding keys are <code>&lt;unit id&gt;.&lt;control&gt;</code>. Controls include <code>bank-left</code>, <code>bank-right</code>, <code>channel-left</code>, <code>channel-right</code>, <code>transport-play</code>, <code>transport-stop</code>, <code>transport-record</code>, <code>transport-rewind</code>, <code>transport-forward</code>, <code>flip</code>, <code>global-view</code> and <code>f1</code>–<code>f8</code> where the device has them.</p>
        <p>Actions:</p>
        <ul>
          <li><code>bank.step</code> — move a group by <code>delta</code> strides.</li>
          <li><code>layer.step</code> — move through the group's ordered <code>layers</code> list.</li>
          <li><code>bank.goto</code> — jump to an absolute bank number.</li>
          <li><code>layer.set</code> — change a group's layer, for example from channels to buses.</li>
          <li><code>mode.activate</code> — switch the whole surface to another mode.</li>
          <li><code>master.target</code> — change what the master fader controls.</li>
          <li><code>none</code> — explicitly leave a button unbound.</li>
        </ul>
      </details>

      <details>
        <summary>Choosing bank order in the GUI</summary>
        <p>Open <strong>Configure</strong> and find <strong>Fader bank order</strong>. Each mode/group shows its layers as chips. Use <strong>↑</strong>/<strong>↓</strong> to change the order, <strong>×</strong> to remove a bank and <strong>Add bank</strong> to insert another. Bind a button to <code>layer.step</code> to move through that order.</p>
        <p>Example: bind the X-TOUCH bank buttons to <code>layer.step</code>, with <code>layers: ["channels", "buses", "matrices", "dcas"]</code>. Bank-left/right then change the bank type; channel-left/right can stay on <code>bank.step</code> to page 8 channels at a time.</p>
      </details>

      <details>
        <summary>Two units, 16 channels</summary>
        <p>Put both units in the same group and set <code>stride: 16</code>. The first unit gets the first 8 slots, the second gets the next 8. One bank button on either unit moves both units together.</p>
        <pre><code>"groups": {
  "channels": {
    "id": "channels",
    "units": ["ext-1", "ext-2"],
    "layer": "channels",
    "stride": 16,
    "rememberOffset": true
  }
}</code></pre>
        <p>If you want independent banks, give each unit its own group. The pages are then independent until you bind a button to move both groups.</p>
      </details>

      <details>
        <summary>Learning a button interactively</summary>
        <p>Open <strong>Configure → Learn a button</strong>. Choose the unit, enter the action JSON, press <strong>Learn</strong>, then press the physical button. The next button/note is captured and saved to the active mode.</p>
        <p>Examples:</p>
        <pre><code>{ "action": "bank.step", "group": "channels", "delta": 1 }
{ "action": "layer.step", "group": "channels", "delta": 1 }
{ "action": "mode.activate", "mode": "xtouch" }
{ "action": "master.target", "target": { "kind": "main", "id": "st" } }</code></pre>
        <p>Slot buttons can be learned individually, for example <code>smc.mute-1</code>. A learned binding overrides the default mute/select behaviour for that button.</p>
      </details>

      <details>
        <summary>Troubleshooting</summary>
        <ul>
          <li><strong>No controller appears:</strong> the bridge must use <code>-model generic</code>; check the unit endpoint and <code>device</code> id. <code>GET /proxy/api/surfaces</code> shows connection state.</li>
          <li><strong>Faders move but the desk does not:</strong> the desk must be connected and surface writes use the operator role.</li>
          <li><strong>Wrong strips move:</strong> check <code>layer</code>, <code>offset</code>, and the order of <code>units</code> in the group.</li>
          <li><strong>Bank buttons do nothing:</strong> check the binding key matches the unit id exactly, and that the control exists on that model.</li>
          <li><strong>Mode switch does not apply:</strong> <code>mode.activate</code> must name a mode in the same <code>modes</code> array.</li>
        </ul>
      </details>
    </div>`
}


function defaultLearnAction(): unknown {
  if (!editorConfig) return { action: 'bank.step', group: 'channels', delta: 1 }
  const firstMode = editorConfig.modes[0] as any
  const modeId = firstMode?.id ?? editorConfig.defaultMode ?? 'channels'
  return { action: 'mode.activate', mode: modeId }
}

async function startLearn(): Promise<void> {
  if (!editorConfig) return
  const editor = ensureEditor()
  const unitId = editor.querySelector<HTMLSelectElement>('[data-learn-unit]')?.value
  const actionText = editor.querySelector<HTMLTextAreaElement>('[data-learn-action]')?.value ?? ''
  if (!unitId) {
    learnNotice = 'Choose a controller first'
    renderEditor()
    return
  }
  let action: unknown
  try {
    action = JSON.parse(actionText)
    if (!action || typeof action !== 'object' || typeof (action as { action?: unknown }).action !== 'string') {
      throw new Error('Action must be an object with an action field')
    }
  } catch (error) {
    learnNotice = error instanceof Error ? error.message : String(error)
    renderEditor()
    return
  }

  learnNotice = `Waiting for a button on ${unitId}…`
  renderEditor()
  try {
    const response = await fetch('/proxy/api/surfaces/learn', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unitId, action }),
    })
    const body = (await response.json().catch(() => null)) as {
      error?: string
      control?: string
      surfaces?: EditableSurfaces | null
    } | null
    if (!response.ok) {
      throw new Error(body?.error ?? `learn failed (${response.status})`)
    }
    learnNotice = `Mapped ${body?.control ?? 'button'}`
    if (body?.surfaces) editorConfig = structuredClone(body.surfaces)
    renderEditor()
  } catch (error) {
    learnNotice = error instanceof Error ? error.message : String(error)
    renderEditor()
  }
}

function ensureEditor(): HTMLElement {
  const existing = document.getElementById('surface-config-editor')
  if (existing) return existing
  const editor = document.createElement('section')
  editor.id = 'surface-config-editor'
  editor.className = 'srf-editor'
  editor.hidden = true
  document.body.append(editor)
  editor.addEventListener('click', (event) => {
    const target = event.target as Element | null
    if (target?.closest('[data-editor-close]')) {
      editorVisible = false
      renderEditor()
      return
    }
    if (target?.closest('[data-editor-add]')) {
      syncUnitsFromDom()
      if (!editorConfig) return
      const used = new Set(editorConfig.units.map((unit) => unit.id))
      let index = editorConfig.units.length + 1
      let id = `controller-${index}`
      while (used.has(id)) {
        index += 1
        id = `controller-${index}`
      }
      editorConfig.units.push({
        id,
        model: 'smc-mixer',
        transport: 'ws-bridge',
        endpoint: 'ws://127.0.0.1:9123',
      })
      renderEditor()
      return
    }
    if (target?.closest('[data-editor-remove]')) {
      syncUnitsFromDom()
      if (!editorConfig) return
      const row = target.closest<HTMLElement>('[data-unit-index]')
      const index = Number(row?.dataset.unitIndex)
      if (Number.isInteger(index)) editorConfig.units.splice(index, 1)
      renderEditor()
      return
    }
    if (target?.closest('[data-bank-up]')) {
      moveBank(target, 'up')
      return
    }
    if (target?.closest('[data-bank-down]')) {
      moveBank(target, 'down')
      return
    }
    if (target?.closest('[data-bank-remove]')) {
      removeBank(target)
      return
    }
    if (target?.closest('[data-bank-add]')) {
      addBank(target)
      return
    }
    if (target?.closest('[data-learn-start]')) {
      void startLearn()
      return
    }
    if (target?.closest('[data-editor-save]')) {
      void saveEditor()
    }
  })
  return editor
}

function defaultModeForUnit(unit: EditableUnit): unknown {
  return {
    id: 'channels',
    name: 'Channels',
    groups: {
      channels: {
        id: 'channels',
        units: [unit.id],
        layer: 'channels',
        offset: 0,
        stride: 8,
      },
    },
    units: { [unit.id]: { group: 'channels' } },
    bindings: {
      [`${unit.id}.bank-left`]: {
        action: 'bank.step',
        group: 'channels',
        delta: -1,
      },
      [`${unit.id}.bank-right`]: {
        action: 'bank.step',
        group: 'channels',
        delta: 1,
      },
      [`${unit.id}.channel-left`]: {
        action: 'bank.step',
        group: 'channels',
        delta: -1,
      },
      [`${unit.id}.channel-right`]: {
        action: 'bank.step',
        group: 'channels',
        delta: 1,
      },
    },
  }
}

async function openEditor(): Promise<void> {
  try {
    const response = await fetch('/proxy/api/surfaces/config', {
      credentials: 'same-origin',
    })
    if (!response.ok) {
      throw new Error(`could not load surface config (${response.status})`)
    }
    const data = (await response.json()) as {
      surfaces: EditableSurfaces | null
    }
    const config = data.surfaces
      ? structuredClone(data.surfaces)
      : { units: [], modes: [], defaultMode: 'channels' }
    if (config.units.length === 0) {
      config.units.push({
        id: 'smc',
        model: 'smc-mixer',
        transport: 'ws-bridge',
        endpoint: 'ws://127.0.0.1:9123',
      })
    }
    if (config.modes.length === 0) {
      config.modes = [defaultModeForUnit(config.units[0])]
    }
    if (!config.defaultMode) config.defaultMode = 'channels'
    editorConfig = config
    editorError = null
    learnNotice = null
    editorVisible = true
    renderEditor()
  } catch (error) {
    editorError = error instanceof Error ? error.message : String(error)
    editorConfig = { units: [], modes: [], defaultMode: 'channels' }
    editorVisible = true
    renderEditor()
  }
}


function syncModesFromDom(): boolean {
  if (!editorConfig) return false
  const editor = ensureEditor()
  const text = editor.querySelector<HTMLTextAreaElement>('[data-editor-modes]')?.value
  if (text === undefined) return true
  try {
    const parsed = JSON.parse(text) as unknown
    if (!Array.isArray(parsed)) throw new Error('Modes must be a JSON array')
    editorConfig.modes = parsed
    return true
  } catch (error) {
    editorError = error instanceof Error ? error.message : String(error)
    return false
  }
}

function modeGroups(target: Element): {
  mode: any
  group: any
  modeIndex: number
  groupId: string
} | null {
  const holder = target.closest<HTMLElement>('[data-bank-group]')
  if (!holder || !editorConfig) return null
  const modeIndex = Number(holder.dataset.modeIndex)
  const groupId = holder.dataset.groupId ?? ''
  const mode = editorConfig.modes[modeIndex] as any
  const group = mode?.groups?.[groupId]
  if (!mode || !group) return null
  return { mode, group, modeIndex, groupId }
}

function bankLayers(group: any): string[] {
  return Array.isArray(group.layers) && group.layers.length
    ? [...group.layers]
    : [group.layer]
}

function commitBankLayers(holder: HTMLElement, layers: string[]): void {
  if (!editorConfig) return
  const modeIndex = Number(holder.dataset.modeIndex)
  const groupId = holder.dataset.groupId ?? ''
  const group = (editorConfig.modes[modeIndex] as any)?.groups?.[groupId]
  if (!group) return
  if (layers.length === 0) return
  group.layers = layers
  if (!layers.includes(group.layer)) group.layer = layers[0]
  renderEditor()
}

function addBank(target: Element): void {
  if (!syncModesFromDom()) {
    renderEditor()
    return
  }
  const holder = target.closest<HTMLElement>('[data-bank-group]')
  const context = holder ? modeGroups(target) : null
  if (!holder || !context) return
  const select = holder.querySelector<HTMLSelectElement>('[data-bank-new]')
  const layer = select?.value
  if (!layer) return
  const layers = bankLayers(context.group)
  if (!layers.includes(layer)) layers.push(layer)
  commitBankLayers(holder, layers)
}

function removeBank(target: Element): void {
  if (!syncModesFromDom()) {
    renderEditor()
    return
  }
  const holder = target.closest<HTMLElement>('[data-bank-group]')
  const context = holder ? modeGroups(target) : null
  if (!holder || !context) return
  const layer = (target.closest<HTMLElement>('[data-bank-layer]'))?.dataset.bankLayer
  const layers = bankLayers(context.group).filter((item) => item !== layer)
  commitBankLayers(holder, layers)
}

function moveBank(target: Element, direction: 'up' | 'down'): void {
  if (!syncModesFromDom()) {
    renderEditor()
    return
  }
  const holder = target.closest<HTMLElement>('[data-bank-group]')
  const context = holder ? modeGroups(target) : null
  if (!holder || !context) return
  const layer = (target.closest<HTMLElement>('[data-bank-layer]'))?.dataset.bankLayer
  const layers = bankLayers(context.group)
  const index = layers.indexOf(layer ?? '')
  if (index < 0) return
  const next = direction === 'up' ? index - 1 : index + 1
  if (next < 0 || next >= layers.length) return
  ;[layers[index], layers[next]] = [layers[next], layers[index]]
  commitBankLayers(holder, layers)
}

function bankOrderHtml(): string {
  if (!editorConfig) return ''
  const allLayers = ['channels', 'buses', 'matrices', 'dcas', 'mains', 'custom']
  const modes = editorConfig.modes as any[]
  return modes
    .map((mode, modeIndex) => {
      const groups = Object.entries(mode?.groups ?? {}) as [string, any][]
      return groups
        .map(([groupId, group]) => {
          const layers = bankLayers(group)
          const missing = allLayers.filter((layer) => !layers.includes(layer))
          return `<div class="srf-bank-group" data-bank-group data-mode-index="${modeIndex}" data-group-id="${escapeHtml(groupId)}">
            <div class="srf-bank-head"><strong>${escapeHtml(mode?.name ?? mode?.id ?? 'Mode')}</strong><span>${escapeHtml(groupId)}</span></div>
            <div class="srf-bank-chips">
              ${layers
                .map(
                  (layer, index) => `<span class="srf-bank-chip" data-bank-layer="${layer}">
                    <b>${layer}</b>
                    <button type="button" data-bank-up ${index === 0 ? 'disabled' : ''} title="Move up">↑</button>
                    <button type="button" data-bank-down ${index === layers.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
                    <button type="button" data-bank-remove title="Remove">×</button>
                  </span>`,
                )
                .join('')}
            </div>
            <div class="srf-bank-add">
              <select data-bank-new>${missing.map((layer) => `<option value="${layer}">${layer}</option>`).join('')}</select>
              <button type="button" data-bank-add ${missing.length === 0 ? 'disabled' : ''}>Add bank</button>
            </div>
          </div>`
        })
        .join('')
    })
    .join('')
}

function syncUnitsFromDom(): void {
  if (!editorConfig) return
  const editor = ensureEditor()
  editor
    .querySelectorAll<HTMLElement>('[data-unit-index]')
    .forEach((row) => {
      const index = Number(row.dataset.unitIndex)
      const unit = editorConfig?.units[index]
      if (!unit) return
      row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-field]').forEach(
        (field) => {
          if (!field.dataset.field) return
          if (field instanceof HTMLInputElement && field.type === 'checkbox') {
            ;(unit as unknown as Record<string, boolean>)[field.dataset.field] =
              field.checked
          } else {
            ;(unit as unknown as Record<string, string>)[field.dataset.field] =
              field.value
          }
        },
      )
    })
}

function renderEditor(): void {
  const editor = ensureEditor()
  editor.hidden = !editorVisible
  if (!editorVisible || !editorConfig) return

  const unitRows = editorConfig.units
    .map(
      (unit, index) => `<article class="srf-editor-unit" data-unit-index="${index}">
        <div class="srf-editor-row">
          <label>ID<input data-field="id" value="${escapeHtml(unit.id)}" /></label>
          <label>Model<select data-field="model">${SURFACE_MODELS.map(
            (model) => `<option value="${model}" ${model === unit.model ? 'selected' : ''}>${SURFACE_PROFILES[model].label}</option>`,
          ).join('')}</select></label>
          <label>Transport<select data-field="transport">${['ws-bridge', 'rtp', 'rtpmidid', 'alsa', 'pipewire', 'jack'].map(
            (transport) => `<option value="${transport}" ${transport === unit.transport ? 'selected' : ''}>${transport}</option>`,
          ).join('')}</select></label>
          <button type="button" class="srf-icon" data-editor-remove title="Remove controller">×</button>
        </div>
        <div class="srf-editor-row">
          <label>Endpoint<input data-field="endpoint" value="${escapeHtml(unit.endpoint ?? '')}" placeholder="ws://127.0.0.1:9123" /></label>
          <label>Device<input data-field="device" value="${escapeHtml(unit.device ?? '')}" placeholder="smc" /></label>
          <label>Token<input data-field="token" type="password" value="${escapeHtml(unit.token ?? '')}" placeholder="optional" /></label>
          <label class="srf-check">Soft takeover<input data-field="softTakeover" type="checkbox" ${(unit.softTakeover ?? SURFACE_PROFILES[unit.model as SurfaceModel]?.motorFaders === false) ? 'checked' : ''} /></label>
        </div>
      </article>`,
    )
    .join('')

  editor.innerHTML = `<header>
      <div><p class="srf-eyebrow">Surface config</p><strong>Controllers and modes</strong></div>
      <button type="button" data-editor-close aria-label="Close configuration">×</button>
    </header>
    <div class="srf-editor-body">
      ${editorError ? `<div class="srf-editor-error">${escapeHtml(editorError)}</div>` : ''}
      <div class="srf-editor-units">${unitRows}</div>
      <button type="button" class="srf-monitor-button" data-editor-add>Add controller</button>
      <section class="srf-bank-section">
        <h3>Fader bank order</h3>
        <p>These are the layers the <code>layer.step</code> action cycles through, in this order. Use bank buttons for this list and channel buttons to page inside the current bank.</p>
        ${bankOrderHtml() || '<p class="srf-editor-hint">Add a mode with a group first.</p>'}
      </section>
      <section class="srf-bank-section">
        <h3>Learn a button</h3>
        <p>Choose a unit, provide the action JSON, press <strong>Learn</strong>, then press the physical button. The binding is added to the active mode and written to the config file. Save any unit/mode edits before learning.</p>
        <label class="srf-editor-wide">Unit
          <select data-learn-unit>${editorConfig.units.map((unit) => `<option value="${escapeHtml(unit.id)}">${escapeHtml(unit.id)} · ${escapeHtml(unit.model)}</option>`).join('')}</select>
        </label>
        <label class="srf-editor-wide">Action JSON
          <textarea data-learn-action spellcheck="false">${escapeHtml(JSON.stringify(defaultLearnAction(), null, 2))}</textarea>
        </label>
        <div class="srf-bank-add">
          <button type="button" class="srf-monitor-button" data-learn-start>Learn button</button>
          <span class="srf-learn-status">${escapeHtml(learnNotice ?? '')}</span>
        </div>
      </section>
      <label class="srf-editor-wide">Default mode<input data-editor-default value="${escapeHtml(editorConfig.defaultMode ?? '')}" placeholder="channels" /></label>
      <label class="srf-editor-wide">Modes and bindings (JSON)
        <textarea data-editor-modes spellcheck="false">${escapeHtml(JSON.stringify(editorConfig.modes, null, 2))}</textarea>
      </label>
      <p class="srf-editor-hint">Only the ws-bridge transport is active today. Other transports are stored for later implementations. Changes are written to the config file and applied immediately.</p>
      <footer>
        <button type="button" class="srf-monitor-button" data-editor-close>Cancel</button>
        <button type="button" class="srf-monitor-button is-primary" data-editor-save>Save and apply</button>
      </footer>
    </div>`
}

async function saveEditor(): Promise<void> {
  if (!editorConfig) return
  syncUnitsFromDom()
  const editor = ensureEditor()
  const modesText = editor.querySelector<HTMLTextAreaElement>('[data-editor-modes]')?.value ?? '[]'
  const defaultMode = editor.querySelector<HTMLInputElement>('[data-editor-default]')?.value.trim()

  try {
    const modes = JSON.parse(modesText) as unknown
    if (!Array.isArray(modes)) throw new Error('Modes must be a JSON array')
    const units = editorConfig.units.map((unit) => ({
      ...unit,
      id: unit.id.trim(),
      endpoint: unit.endpoint?.trim() || undefined,
      device: unit.device?.trim() || undefined,
      token: unit.token?.trim() || undefined,
      softTakeover:
        typeof unit.softTakeover === 'boolean' ? unit.softTakeover : undefined,
    }))
    const ids = new Set<string>()
    for (const unit of units) {
      if (!unit.id) throw new Error('Every controller needs an ID')
      if (ids.has(unit.id)) throw new Error(`Duplicate controller ID: ${unit.id}`)
      ids.add(unit.id)
    }
    if (units.length === 0) throw new Error('Add at least one controller')
    if (modes.length === 0) modes.push(defaultModeForUnit(units[0]))
    const response = await fetch('/proxy/api/surfaces/config', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        surfaces: { units, modes, defaultMode: defaultMode || undefined },
      }),
    })
    const body = (await response.json().catch(() => null)) as {
      error?: string
    } | null
    if (!response.ok) throw new Error(body?.error ?? `save failed (${response.status})`)
    editorVisible = false
    editorError = null
    renderEditor()
    await refreshInputs()
    await load()
  } catch (error) {
    editorError = error instanceof Error ? error.message : String(error)
    renderEditor()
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
