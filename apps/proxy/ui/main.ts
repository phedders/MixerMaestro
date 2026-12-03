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
let error: string | null = null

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
  root.innerHTML = shell(`
    <section class="sm-head">
      <div>
        <p class="sm-eyebrow">Central service</p>
        <h1>Proxy</h1>
        <p>${identity ? `${identity.name} · ${identity.model} · firmware ${identity.firmware || '—'}` : status?.message ?? 'Waiting for the desk'}</p>
      </div>
      <span class="sm-pill is-${status?.state ?? 'offline'}"><i></i>${status?.state ?? 'starting'}</span>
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
          <label>Host <input name="host" value="${escapeAttr(status?.host ?? '192.168.1.100')}" placeholder="192.168.1.100" /></label>
          <label>Port <input name="port" value="${status?.port ?? 10023}" inputmode="numeric" /></label>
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

function bind(): void {
  document.getElementById('desk-form')?.addEventListener('submit', (event) => {
    event.preventDefault()
    const data = new FormData(event.target as HTMLFormElement)
    void reconnect('live', String(data.get('host') ?? ''), Number(data.get('port')))
  })
  document.getElementById('demo')?.addEventListener('click', () => void reconnect('demo'))
  document.getElementById('scan')?.addEventListener('click', () => void scan())
}

async function reconnect(mode: 'demo' | 'live', host?: string, port?: number): Promise<void> {
  try {
    await request('/proxy/api/reconnect', { method: 'POST', body: JSON.stringify({ mode, host, port }) })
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
          if (input) input.value = (button as HTMLButtonElement).dataset.host ?? ''
        })
      })
    }
  } catch (problem) {
    if (target) target.innerHTML = `<p class="sm-error">${escapeHtml(text(problem))}</p>`
  }
}

async function load(): Promise<void> {
  try {
    const [statusData, clientData, policyData] = await Promise.all([
      request<{ status: Status }>('/proxy/api/status'),
      request<{ clients: Client[] }>('/proxy/api/clients'),
      request<Policy>('/proxy/api/policy'),
    ])
    status = statusData.status
    clients = clientData.clients
    policy = policyData
    error = null
  } catch (problem) {
    error = text(problem)
  }
  render()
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
