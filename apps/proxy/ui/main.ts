import '../../../packages/ui/base.css'
import './ui.css'

interface Status {
  state: string
  mode: string
  message: string
  host: string
  port: number
  identity: { name: string; model: string; firmware: string } | null
  params: number
  udpClients: number
  webClients: number
  retry: { attempt: number; delayMs: number; nextRetryAt: number } | null
}

interface DeskEntry {
  host: string
  port: number
  autoConnect: boolean
  name?: string
  model?: string
  lastConnectedAt?: number
}

interface DesksResponse {
  desks: DeskEntry[]
  active: { mode: string; host: string; port: number; state: string; retry: Status['retry'] }
}

interface Client {
  id: string
  label: string
  role: string
  subscribed: boolean
  meters: number[]
  packets: number
  writes: number
  blocked: number
  lastSeen: number
}

interface WledSource {
  kind: 'channel' | 'bus' | 'main' | 'fx'
  index: number
}

interface WledConfig {
  enabled: boolean
  protocol: 'drgb' | 'dnrgb' | 'ddp' | 'e131' | 'artnet'
  host: string
  port: number
  leds: number
  sources: WledSource[]
  selection: 'priority' | 'loudest'
  thresholdDb: number
  minDb: number
  maxDb: number
  style: 'bar' | 'solid' | 'dot'
  gradient: string[]
  gamma: number
  fps: number
  reverse: boolean
  timeout: number
  universe: number
}

interface WledStatus {
  enabled: boolean
  protocol: string
  activeSource: string
  level: number
  levelDb: number | null
  lastSentAt: number | null
  lastError: string | null
  sentPackets: number
  requiredBanks: number[]
  limits: { channels: number; buses: number; fx: number; mains: number }
}

interface Policy {
  defaultRole: string
  acl: { cidr: string; role: string; label?: string }[]
  users: { name: string; role: string }[]
}

function appHref(id: 'main' | 'mixer' | 'flows' | 'proxy' | 'surfaces'): string {
  if (import.meta.env.DEV) return id === 'main' ? '/main.html' : id === 'flows' ? '/' : `/${id}.html`
  return id === 'main' ? '/' : `/${id}/`
}

const root = document.getElementById('proxy-root')!
let status: Status | null = null
let clients: Client[] = []
let policy: Policy | null = null
let desks: DeskEntry[] = []
let wledStatus: WledStatus | null = null
let wledDraft: WledConfig | null = null
let wledDirty = false
let wledNotice: string | null = null
/** Keep desk form edits across the status poll; clears after a reconnect. */
let deskDraft = { host: '', port: '', dirty: false }
let error: string | null = null
let now = Date.now()

function shell(content: string): string {
  const embed = new URLSearchParams(window.location.search).get('embed') === '1'
  return `
    <div class="sm-page${embed ? ' is-embedded' : ''}">
      <header class="sm-top">
        <a class="sm-brand" href="${appHref('main')}">
          <span class="sm-mark"><i></i><i></i><i></i></span>
          <span><strong>Mixer Maestro</strong><small>Proxy</small></span>
        </a>
        <nav>
          <a href="${appHref('main')}">Main</a>
          <a href="${appHref('mixer')}">Mixer</a>
          <a href="${appHref('flows')}">Flows</a>
          <a href="${appHref('surfaces')}">Surfaces</a>
        </nav>
      </header>
      <main class="sm-main">${content}</main>
    </div>`
}

function render(): void {
  const identity = status?.identity
  const deskHost = deskDraft.dirty
    ? deskDraft.host
    : status?.host ?? '192.168.1.100'
  const deskPort = deskDraft.dirty
    ? deskDraft.port
    : String(status?.port ?? 10023)
  root.innerHTML = shell(`
    <section class="sm-head">
      <div>
        <p class="sm-eyebrow">Central service</p>
        <h1>Proxy</h1>
        <p>${identity ? `${identity.name} · ${identity.model} · firmware ${identity.firmware || '—'}` : status?.message ?? 'Waiting for the desk'}</p>
      </div>
      <div class="sm-head-status">
        <span class="sm-pill is-${status?.state ?? 'offline'}"><i></i>${status?.state ?? 'starting'}</span>
        ${status?.retry ? `<span class="sm-retry" id="retry-count">Retry ${status.retry.attempt} in ${remainingSeconds(status.retry)}s</span>` : ''}
      </div>
    </section>

    ${error ? `<div class="sm-error">${escapeHtml(error)}</div>` : ''}

    <section class="sm-stats">
      ${stat('Parameters', status?.params ?? 0)}
      ${stat('UDP clients', status?.udpClients ?? 0)}
      ${stat('Web sessions', status?.webClients ?? 0)}
      ${stat('Desk', status?.mode ?? '—')}
    </section>

    <section class="sm-grid">
      <div class="sm-panel">
        <div class="sm-panel-head"><h2>Desk connection</h2><span>${status?.host || 'demo'}:${status?.port ?? 10023}</span></div>
        <form id="desk-form" class="sm-form">
          <label>Host <input name="host" value="${escapeAttr(deskHost)}" placeholder="192.168.1.100" /></label>
          <label>Port <input name="port" value="${escapeAttr(deskPort)}" inputmode="numeric" /></label>
          <div class="sm-actions">
            <button type="submit" class="sm-primary">Connect desk</button>
            <button type="button" id="demo" class="sm-button">Use demo</button>
            <button type="button" id="scan" class="sm-button">Scan network</button>
          </div>
        </form>
        <div id="scan-results" class="sm-scan"></div>
      </div>

      <div class="sm-panel">
        <div class="sm-panel-head"><h2>Policy</h2><span>${policy?.defaultRole ?? 'viewer'} default</span></div>
        <div class="sm-list">
          ${(policy?.acl ?? []).map((rule) => `<div><code>${escapeHtml(rule.cidr)}</code><span class="sm-role">${escapeHtml(rule.role)}</span><small>${escapeHtml(rule.label ?? '')}</small></div>`).join('') || '<p class="sm-muted">Default role only.</p>'}
        </div>
        <h3 class="sm-subhead">Users</h3>
        <div class="sm-list">
          ${(policy?.users ?? []).map((user) => `<div><span>${escapeHtml(user.name)}</span><span class="sm-role">${escapeHtml(user.role)}</span></div>`).join('')}
        </div>
      </div>
    </section>

    ${renderWledPanel()}

    <section class="sm-panel">
      <div class="sm-panel-head"><h2>Previous desks</h2><span>${desks.length} remembered</span></div>
      <div class="sm-desk-list">
        ${desks.map((desk) => `
          <div class="sm-desk">
            <div class="sm-desk-main">
              <strong>${escapeHtml(desk.name || desk.host)}</strong>
              <span>${escapeHtml(desk.model || 'X32')} · ${escapeHtml(desk.host)}:${desk.port}</span>
            </div>
            <label class="sm-check" title="Use this desk at startup">
              <input type="checkbox" data-auto="${escapeAttr(desk.host)}" data-port="${desk.port}" ${desk.autoConnect ? 'checked' : ''} />
              Auto
            </label>
            <button type="button" class="sm-button" data-connect="${escapeAttr(desk.host)}" data-port="${desk.port}">Connect</button>
            <button type="button" class="sm-icon" data-remove="${escapeAttr(desk.host)}" data-port="${desk.port}" title="Remove from history">×</button>
          </div>`).join('') || '<p class="sm-muted">No desks remembered yet. Connect one below.</p>'}
      </div>
      <p class="sm-hint">Auto-connect is exclusive; the checked desk is restored at startup. A dropped connection is always retried, even when auto-connect is off.</p>
    </section>

    <section class="sm-panel">
      <div class="sm-panel-head"><h2>UDP clients</h2><span>${clients.length} connected</span></div>
      <div class="sm-table-wrap">
        <table class="sm-table">
          <thead><tr><th>Endpoint</th><th>Label</th><th>Role</th><th>Xremote</th><th>Meters</th><th>Packets</th><th>Writes</th><th>Blocked</th></tr></thead>
          <tbody>
            ${clients.map((client) => `
              <tr>
                <td class="mono">${escapeHtml(client.id)}</td>
                <td>${escapeHtml(client.label)}</td>
                <td>${escapeHtml(client.role)}</td>
                <td>${client.subscribed ? 'on' : 'off'}</td>
                <td class="mono">${client.meters.join(' ') || '—'}</td>
                <td class="mono">${client.packets}</td>
                <td class="mono">${client.writes}</td>
                <td class="mono">${client.blocked}</td>
              </tr>`).join('') || '<tr><td colspan="8">No Xremote clients.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `)
  bind()
}

function renderWledPanel(): string {
  const draft = wledDraft
  if (!draft) {
    return '<section class="sm-panel"><div class="sm-panel-head"><h2>WLED output</h2></div><p class="sm-muted">Loading WLED settings…</p></section>'
  }
  const status = wledStatus
  const live = Math.max(0, Math.min(1, status?.level ?? 0)) * 100
  const active = status?.activeSource && status.activeSource !== '—' ? status.activeSource : 'silent'
  const level = status && Number.isFinite(status.levelDb) ? `${status.levelDb.toFixed(1)} dB` : '−∞'
  const limits = status?.limits ?? { channels: 32, buses: 16, fx: 8, mains: 4 }
  const protocol = draft.protocol
  const portHint = protocol === 'drgb' || protocol === 'dnrgb' ? '' : 'Standard port is used for this protocol'
  return `
    <section class="sm-panel" id="wled-panel">
      <div class="sm-panel-head">
        <h2>WLED output</h2>
        <span>${draft.enabled ? 'enabled' : 'disabled'}${status?.lastError ? ' · error' : ''}</span>
      </div>
      <div class="sm-wled-live">
        <div class="sm-wled-meter"><i style="width:${live.toFixed(1)}%"></i></div>
        <span>${escapeHtml(active)} · ${escapeHtml(level)}</span>
        <span class="sm-muted">${status?.sentPackets ?? 0} packets</span>
      </div>
      ${status?.lastError ? `<div class="sm-error">${escapeHtml(status.lastError)}</div>` : ''}
      <form id="wled-form" class="sm-wled-form">
        <div class="sm-wled-grid">
          <label class="sm-check"><input type="checkbox" data-wled="enabled" ${draft.enabled ? 'checked' : ''} /> Enabled</label>
          <label>Protocol
            <select data-wled="protocol">
              ${options(['drgb', 'dnrgb', 'ddp', 'e131', 'artnet'], protocol)}
            </select>
          </label>
          <label>Host <input data-wled="host" value="${escapeAttr(draft.host)}" placeholder="192.168.1.50" /></label>
          <label>Port <input data-wled="port" type="number" value="${draft.port}" /> <small>${escapeHtml(portHint)}</small></label>
          <label>LEDs <input data-wled="leds" type="number" min="1" max="2000" value="${draft.leds}" /></label>
          <label>FPS <input data-wled="fps" type="number" min="1" max="60" value="${draft.fps}" /></label>
          <label>Style
            <select data-wled="style">${options(['bar', 'solid', 'dot'], draft.style)}</select>
          </label>
          <label>Selection
            <select data-wled="selection">${options(['priority', 'loudest'], draft.selection)}</select>
          </label>
          <label>Threshold dB <input data-wled="thresholdDb" type="number" step="1" value="${draft.thresholdDb}" /></label>
          <label>Min dB <input data-wled="minDb" type="number" step="1" value="${draft.minDb}" /></label>
          <label>Max dB <input data-wled="maxDb" type="number" step="1" value="${draft.maxDb}" /></label>
          <label>Gamma <input data-wled="gamma" type="number" step="0.1" min="0.5" max="4" value="${draft.gamma}" /></label>
          <label>Gradient <input data-wled="gradient" value="${escapeAttr(draft.gradient.join(', '))}" placeholder="#00d26a, #ffd166, #ff4d4d" /></label>
          <label>Universe <input data-wled="universe" type="number" min="1" max="63999" value="${draft.universe}" /></label>
          <label>Timeout <input data-wled="timeout" type="number" min="1" max="255" value="${draft.timeout}" /></label>
          <label class="sm-check"><input type="checkbox" data-wled="reverse" ${draft.reverse ? 'checked' : ''} /> Reverse</label>
        </div>

        <h3 class="sm-subhead">Priority sources</h3>
        <p class="sm-hint">In priority mode the first source above the threshold wins; otherwise the first source is used. Loudest picks the highest level.</p>
        <div class="sm-wled-sources">
          ${draft.sources.map((source, index) => sourceRow(source, index, limits, draft.sources.length)).join('') || '<p class="sm-muted">No sources configured.</p>'}
        </div>
        <div class="sm-actions">
          <button type="button" id="wled-add-source" class="sm-button">Add source</button>
          <button type="submit" class="sm-primary">Save WLED</button>
          <button type="button" id="wled-test" class="sm-button">Test pattern</button>
          <span class="sm-muted">${wledNotice ? escapeHtml(wledNotice) : wledDirty ? 'Unsaved changes' : ''}</span>
        </div>
      </form>
    </section>`
}

function sourceRow(
  source: WledSource,
  index: number,
  limits: WledStatus['limits'],
  total: number,
): string {
  const kindOptions = options(['channel', 'bus', 'main', 'fx'], source.kind)
  const max =
    source.kind === 'main'
      ? 3
      : source.kind === 'channel'
        ? limits.channels
        : source.kind === 'bus'
          ? limits.buses
          : limits.fx
  const indexControl =
    source.kind === 'main'
      ? `<select data-source-index="${index}">${['L', 'R', 'ST', 'M'].map((label, value) => `<option value="${value}" ${source.index === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`
      : `<input data-source-index="${index}" type="number" min="1" max="${max}" value="${source.index}" />`
  return `
    <div class="sm-wled-source">
      <span class="sm-muted">${index + 1}</span>
      <select data-source-kind="${index}">${kindOptions}</select>
      ${indexControl}
      <button type="button" class="sm-icon" data-source-up="${index}" title="Higher priority" ${index === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="sm-icon" data-source-down="${index}" title="Lower priority" ${index >= total - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" class="sm-icon" data-source-remove="${index}" title="Remove">×</button>
    </div>`
}

function options(values: string[], selected: string): string {
  return values
    .map(
      (value) =>
        `<option value="${escapeAttr(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(value)}</option>`,
    )
    .join('')
}

function bind(): void {
  const deskForm = document.getElementById('desk-form') as HTMLFormElement | null
  deskForm?.addEventListener('submit', (event) => {
    event.preventDefault()
    const data = new FormData(event.target as HTMLFormElement)
    void reconnect('live', String(data.get('host') ?? ''), Number(data.get('port')))
  })
  deskForm?.addEventListener('input', () => {
    const data = new FormData(deskForm)
    deskDraft = {
      host: String(data.get('host') ?? ''),
      port: String(data.get('port') ?? ''),
      dirty: true,
    }
  })
  document.getElementById('demo')?.addEventListener('click', () => void reconnect('demo'))
  document.getElementById('scan')?.addEventListener('click', () => void scan())

  document.querySelectorAll<HTMLInputElement>('input[data-auto]').forEach((input) => {
    input.addEventListener('change', () => {
      void setAuto(input.dataset.auto ?? '', Number(input.dataset.port), input.checked)
    })
  })
  document.querySelectorAll<HTMLButtonElement>('button[data-connect]').forEach((button) => {
    button.addEventListener('click', () => {
      void reconnect('live', button.dataset.connect ?? '', Number(button.dataset.port))
    })
  })
  document.querySelectorAll<HTMLButtonElement>('button[data-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      void removeDesk(button.dataset.remove ?? '', Number(button.dataset.port))
    })
  })
  bindWled()
}

function bindWled(): void {
  const form = document.getElementById('wled-form') as HTMLFormElement | null
  if (!form || !wledDraft) return

  const markDirty = () => {
    wledDirty = true
    wledNotice = null
  }

  form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-wled]').forEach((element) => {
    const update = () => {
      if (!wledDraft) return
      const key = element.dataset.wled as keyof WledConfig
      let value: unknown
      if (element instanceof HTMLInputElement && element.type === 'checkbox') {
        value = element.checked
      } else if (element instanceof HTMLInputElement && element.type === 'number') {
        value = Number(element.value)
      } else {
        value = element.value
      }
      if (key === 'gradient') {
        value = String(value).split(',').map((entry) => entry.trim()).filter(Boolean)
      }
      if (key === 'protocol') {
        const ports: Record<string, number> = {
          drgb: 21324,
          dnrgb: 21324,
          ddp: 4048,
          e131: 5568,
          artnet: 6454,
        }
        wledDraft = { ...wledDraft, protocol: value as WledConfig['protocol'], port: ports[String(value)] ?? wledDraft.port }
        const portInput = document.querySelector<HTMLInputElement>('[data-wled="port"]')
        if (portInput) portInput.value = String(wledDraft.port)
      } else {
        wledDraft = { ...wledDraft, [key]: value } as WledConfig
      }
      markDirty()
    }
    element.addEventListener('input', update)
    element.addEventListener('change', update)
  })

  form.querySelectorAll<HTMLSelectElement>('[data-source-kind]').forEach((select) => {
    select.addEventListener('change', () => {
      if (!wledDraft) return
      const index = Number(select.dataset.sourceKind)
      const source = wledDraft.sources[index]
      if (!source) return
      const kind = select.value as WledSource['kind']
      wledDraft.sources[index] = { kind, index: kind === 'main' ? 0 : 1 }
      markDirty()
      render()
    })
  })

  form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-source-index]').forEach((element) => {
    element.addEventListener('change', () => {
      if (!wledDraft) return
      const index = Number(element.dataset.sourceIndex)
      const source = wledDraft.sources[index]
      if (!source) return
      wledDraft.sources[index] = { ...source, index: Number(element.value) }
      markDirty()
    })
  })

  form.querySelectorAll<HTMLButtonElement>('[data-source-up]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!wledDraft) return
      const index = Number(button.dataset.sourceUp)
      if (index <= 0) return
      const [source] = wledDraft.sources.splice(index, 1)
      wledDraft.sources.splice(index - 1, 0, source)
      markDirty()
      render()
    })
  })

  form.querySelectorAll<HTMLButtonElement>('[data-source-down]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!wledDraft) return
      const index = Number(button.dataset.sourceDown)
      if (index < 0 || index >= wledDraft.sources.length - 1) return
      const [source] = wledDraft.sources.splice(index, 1)
      wledDraft.sources.splice(index + 1, 0, source)
      markDirty()
      render()
    })
  })

  form.querySelectorAll<HTMLButtonElement>('[data-source-remove]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!wledDraft) return
      wledDraft.sources.splice(Number(button.dataset.sourceRemove), 1)
      markDirty()
      render()
    })
  })

  document.getElementById('wled-add-source')?.addEventListener('click', () => {
    if (!wledDraft) return
    wledDraft.sources.push({ kind: 'channel', index: 1 })
    markDirty()
    render()
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void saveWled()
  })

  document.getElementById('wled-test')?.addEventListener('click', () => {
    void testWled()
  })
}

async function saveWled(): Promise<void> {
  if (!wledDraft) return
  try {
    const response = await request<{ config: WledConfig; status: WledStatus }>('/proxy/api/wled', {
      method: 'PUT',
      body: JSON.stringify(wledDraft),
    })
    wledDraft = cloneWled(response.config)
    wledStatus = response.status
    wledDirty = false
    wledNotice = 'Saved'
  } catch (problem) {
    wledNotice = text(problem)
  }
  render()
}

async function testWled(): Promise<void> {
  if (wledDirty) {
    wledNotice = 'Save changes before testing'
    render()
    return
  }
  try {
    await request('/proxy/api/wled/test', { method: 'POST' })
    wledNotice = 'Test pattern sent'
  } catch (problem) {
    wledNotice = text(problem)
  }
  render()
}

function cloneWled(config: WledConfig): WledConfig {
  return {
    ...config,
    gradient: [...config.gradient],
    sources: config.sources.map((source) => ({ ...source })),
  }
}

async function reconnect(mode: 'demo' | 'live', host?: string, port?: number): Promise<void> {
  try {
    await request('/proxy/api/reconnect', { method: 'POST', body: JSON.stringify({ mode, host, port }) })
    deskDraft.dirty = false
    await load()
  } catch (problem) {
    error = text(problem)
    render()
  }
}

async function scan(): Promise<void> {
  const target = document.getElementById('scan-results')
  if (target) target.innerHTML = '<p class="sm-muted">Scanning…</p>'
  try {
    const result = await request<{ consoles: { host: string; name: string; model: string; firmware: string }[] }>(
      '/proxy/api/scan',
      { method: 'POST', body: '{}' },
    )
    if (target) {
      target.innerHTML = result.consoles.length
        ? result.consoles.map((console) => `<button type="button" data-host="${escapeAttr(console.host)}"><strong>${escapeHtml(console.name)}</strong><span>${escapeHtml(console.model)} · ${escapeHtml(console.firmware)} · ${escapeHtml(console.host)}</span></button>`).join('')
        : '<p class="sm-muted">No consoles answered.</p>'
      target.querySelectorAll('button[data-host]').forEach((button) => {
        button.addEventListener('click', () => {
          const input = document.querySelector<HTMLInputElement>('input[name="host"]')
          if (input) {
            input.value = (button as HTMLButtonElement).dataset.host ?? ''
            const portInput = document.querySelector<HTMLInputElement>('input[name="port"]')
            deskDraft = {
              host: input.value,
              port: portInput?.value ?? deskDraft.port,
              dirty: true,
            }
          }
        })
      })
    }
  } catch (problem) {
    if (target) target.innerHTML = `<p class="sm-error">${escapeHtml(text(problem))}</p>`
  }
}

async function setAuto(host: string, port: number, autoConnect: boolean): Promise<void> {
  try {
    await request('/proxy/api/desks', {
      method: 'PATCH',
      body: JSON.stringify({ host, port, autoConnect }),
    })
    await load()
  } catch (problem) {
    error = text(problem)
    render()
  }
}

async function removeDesk(host: string, port: number): Promise<void> {
  try {
    await request(`/proxy/api/desks?host=${encodeURIComponent(host)}&port=${port}`, {
      method: 'DELETE',
    })
    await load()
  } catch (problem) {
    error = text(problem)
    render()
  }
}

function remainingSeconds(retry: Status['retry']): number {
  if (!retry) return 0
  return Math.max(0, Math.ceil((retry.nextRetryAt - now) / 1000))
}

async function load(): Promise<void> {
  try {
    const [statusData, clientData, policyData, wledData] = await Promise.all([
      request<{ status: Status }>('/proxy/api/status'),
      request<{ clients: Client[] }>('/proxy/api/clients'),
      request<Policy>('/proxy/api/policy'),
      request<{ config: WledConfig; status: WledStatus }>('/proxy/api/wled'),
    ])
    status = statusData.status
    clients = clientData.clients
    policy = policyData
    wledStatus = wledData.status
    if (!wledDirty) {
      wledDraft = cloneWled(wledData.config)
    }
    const deskData = await request<DesksResponse>('/proxy/api/desks')
    desks = deskData.desks
    now = Date.now()
    error = null
  } catch (problem) {
    error = text(problem)
  }
  if (!wledDirty && !editingFormField()) render()
}

/**
 * A background status poll must not replace the DOM while someone is typing.
 * The desk form keeps a draft as well; this prevents focus/caret loss in any
 * input or select between the first keypress and the next render.
 */
function editingFormField(): boolean {
  const element = document.activeElement
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  )
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const response = await fetch(url, { credentials: 'same-origin', ...init, headers })
  const body = await response.json().catch(() => null)
  if (response.status === 401) {
    window.location.href = '/'
    throw new Error('Not signed in')
  }
  if (!response.ok) throw new Error(body?.error ?? `${response.status} ${response.statusText}`)
  return body as T
}

function stat(label: string, value: string | number): string {
  return `<div class="sm-stat"><span>${label}</span><strong>${value}</strong></div>`
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)
}

function escapeAttr(value: string): string {
  return escapeHtml(value)
}

void load()
setInterval(() => void load(), 5000)
setInterval(() => {
  if (!status?.retry) return
  now = Date.now()
  const node = document.getElementById('retry-count')
  if (node) node.textContent = `Retry ${status.retry.attempt} in ${remainingSeconds(status.retry)}s`
}, 1000)
