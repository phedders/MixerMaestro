import { useCallback, useEffect, useState } from 'react'
import {
  permissionsForRole,
  ROLE_LABEL,
  ROLES,
  type AppPermissions,
  type Role,
} from '../../../packages/core/xremote.ts'

const APPS: Record<
  string,
  { name: string; path: string; description: string; accent: string }
> = {
  mixer: {
    name: 'Mixer',
    path: '/mixer/',
    description: 'The desk: channels, buses, sends, routing and scenes.',
    accent: '#9bdb4d',
  },
  flows: {
    name: 'Flows',
    path: '/flows/',
    description: 'Read-only signal-flow map, scene import and I/O naming.',
    accent: '#57c7d4',
  },
  proxy: {
    name: 'Proxy',
    path: '/proxy/',
    description: 'X32 connection, UDP clients, policy and raw OSC.',
    accent: '#f2b544',
  },
  surfaces: {
    name: 'Surfaces',
    path: '/surfaces/',
    description: 'X-TOUCH and EXTENDER banks, modes and bindings.',
    accent: '#b08cf0',
  },
}

interface Session {
  user: string
  role: Role
}

interface Overview {
  session: Session & { permissions: AppPermissions }
  status: {
    state: string
    mode: string
    message: string
    host: string
    port: number
    identity: { name: string; model: string; firmware: string; host: string } | null
    retry?: { attempt: number; delayMs: number; nextRetryAt: number } | null
  }
  flows: { ok: boolean; state?: string; message?: string }
  stats: {
    params: number
    udpClients: number
    webClients: number
    users: number
  }
  apps: {
    id: string
    name: string
    path: string
    description: string
    available: boolean
  }[]
  auth: AuthStatus
}

interface AuthStatus {
  passkeys: { enabled: boolean; message: string }
  oauth2: { enabled: boolean; providers: string[]; message: string }
  external: { enabled: boolean; message: string }
}

interface UserEntry {
  name: string
  role: Role
}

interface Settings {
  mixer: string
  desk: { mode: string; host: string; port: number }
  web: { host: string; port: number }
  osc: { host: string; port: number }
  defaultRole: Role
  acl: { cidr: string; role: Role; label: string }[]
  meterBanks: number[]
  clientTtlSeconds: number
  snapshotOnStart: boolean
  logLevel: string
  users: number
  auth: AuthStatus
}

class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  })
  let body: unknown = null
  if ((response.headers.get('content-type') ?? '').includes('application/json')) {
    body = await response.json().catch(() => null)
  }
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : `${response.status} ${response.statusText}`
    throw new ApiError(message, response.status)
  }
  return body as T
}

function appHref(id: string): string {
  if (import.meta.env.DEV) {
    if (id === 'flows') return '/'
    return `/${id}.html`
  }
  return `/${id}/`
}

async function exchangeAssertion(token: string): Promise<Session> {
  return request<Session>('/proxy/api/session/assertion', {
    method: 'POST',
    body: JSON.stringify({ token }),
  })
}

function stripTokenFromUrl(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('token')) return
  url.searchParams.delete('token')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    const loadSession = async () => {
      try {
        const next = await request<Session>('/proxy/api/session')
        if (!cancelled) setSession(next)
      } catch {
        if (!cancelled) setSession(null)
      }
    }
    const applyAssertion = async (token: string, fromUrl: boolean) => {
      try {
        const next = await exchangeAssertion(token)
        if (cancelled) return
        stripTokenFromUrl()
        setSession(next)
      } catch {
        if (fromUrl) await loadSession()
      }
    }

    const queryToken = new URLSearchParams(window.location.search).get('token')
    if (queryToken) void applyAssertion(queryToken, true)
    else void loadSession()

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; token?: unknown } | null
      if (!data || data.type !== 'mixer-maestro:auth' || typeof data.token !== 'string') {
        return
      }
      void applyAssertion(data.token, false)
    }
    window.addEventListener('message', onMessage)
    return () => {
      cancelled = true
      window.removeEventListener('message', onMessage)
    }
  }, [])

  if (session === undefined) {
    return (
      <div className="splash">
        <span className="spinner" />
        <p>Opening Mixer Maestro…</p>
      </div>
    )
  }

  if (!session) {
    return (
      <Login
        onLogin={async (token) => {
          const next = await request<Session>('/proxy/api/session', {
            method: 'POST',
            body: JSON.stringify({ token }),
          })
          setSession(next)
        }}
      />
    )
  }

  return (
    <Dashboard
      initialSession={session}
      onLogout={async () => {
        try {
          await request('/proxy/api/session', { method: 'DELETE' })
        } finally {
          setSession(null)
        }
      }}
    />
  )
}

function Login({ onLogin }: { onLogin(token: string): Promise<void> }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!token.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await onLogin(token.trim())
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 429) {
        setError('Too many attempts. Wait five minutes and try again.')
      } else {
        setError(
          problem instanceof ApiError && problem.status === 401
            ? 'That token was not recognised.'
            : problem instanceof Error
              ? problem.message
              : 'Could not sign in.',
        )
      }
      setBusy(false)
    }
  }

  return (
    <div className="main-login">
      <div className="main-login-card">
        <Brand />
        <p className="main-login-lede">
          One place for the desk, signal flow, surfaces and access control.
        </p>
        <form onSubmit={submit}>
          <label htmlFor="main-token">Access token</label>
          <input
            id="main-token"
            type="password"
            autoFocus
            autoComplete="current-password"
            placeholder="Token from mixer-maestro.config.json"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
          <button type="submit" className="main-primary" disabled={busy || !token.trim()}>
            {busy ? 'Checking…' : 'Enter'}
          </button>
          {error ? <p className="main-error">{error}</p> : null}
        </form>
        <div className="main-login-note">
          <strong>Embedded?</strong> Service-maestro assertions and OAuth2
          providers will connect here. Local tokens remain available for
          standalone installs.
        </div>
      </div>
    </div>
  )
}

function Dashboard({
  initialSession,
  onLogout,
}: {
  initialSession: Session
  onLogout(): Promise<void>
}) {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [tab, setTab] = useState<'home' | 'users' | 'settings'>('home')
  const [error, setError] = useState<string | null>(null)
  const session = overview?.session ?? {
    ...initialSession,
    permissions: permissionsForRole(initialSession.role),
  }
  const admin = session.role === 'admin'
  const embedded =
    new URLSearchParams(window.location.search).get('embed') === '1'

  const loadOverview = useCallback(async () => {
    try {
      const next = await request<Overview>('/main/api/overview')
      setOverview(next)
      setError(null)
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 401) {
        await onLogout()
        return
      }
      setError(problem instanceof Error ? problem.message : 'Could not load status')
    }
  }, [onLogout])

  useEffect(() => {
    void loadOverview()
    const timer = window.setInterval(() => void loadOverview(), 5000)
    return () => window.clearInterval(timer)
  }, [loadOverview])

  useEffect(() => {
    if (!admin && tab !== 'home') setTab('home')
  }, [admin, tab])

  return (
    <div className={`main-shell${embedded ? ' is-embedded' : ''}`}>
      <header className="main-topbar">
        <Brand />
        <nav className="main-nav" aria-label="Main">
          <button
            type="button"
            className={tab === 'home' ? 'is-active' : ''}
            onClick={() => setTab('home')}
          >
            Overview
          </button>
          {admin ? (
            <>
              <button
                type="button"
                className={tab === 'users' ? 'is-active' : ''}
                onClick={() => setTab('users')}
              >
                Users
              </button>
              <button
                type="button"
                className={tab === 'settings' ? 'is-active' : ''}
                onClick={() => setTab('settings')}
              >
                Settings
              </button>
            </>
          ) : null}
        </nav>
        <div className="main-user">
          <span className={`role-badge role-${session.role}`}>
            {ROLE_LABEL[session.role]}
          </span>
          <span>{session.user}</span>
          <button type="button" className="main-link" onClick={() => void onLogout()}>
            Sign out
          </button>
        </div>
      </header>

      <main className="main-content">
        {error ? <div className="main-banner">{error}</div> : null}

        {tab === 'home' ? (
          <Home overview={overview} permissions={session.permissions} />
        ) : null}
        {tab === 'users' && admin ? <Users onError={setError} /> : null}
        {tab === 'settings' && admin ? <SettingsPanel onError={setError} /> : null}
      </main>
    </div>
  )
}

function Home({
  overview,
  permissions,
}: {
  overview: Overview | null
  permissions: AppPermissions
}) {
  const status = overview?.status
  const identity = status?.identity
  return (
    <>
      <section className="main-hero">
        <div>
          <p className="main-eyebrow">Mixer Maestro</p>
          <h1>{identity?.name || 'Main menu'}</h1>
          <p>
            {identity
              ? `${identity.model} · firmware ${identity.firmware || '—'} · ${status?.host || 'demo'}`
              : status?.message || 'Waiting for a desk'}
          </p>
        </div>
        <div className="main-hero-status">
          <span className={`main-state is-${status?.state ?? 'offline'}`}>
            <i />
            {status?.state ?? 'starting'}
          </span>
          {status?.retry ? <RetryBadge retry={status.retry} /> : null}
        </div>
      </section>

      <section className="main-stats">
        <Stat label="Parameters" value={overview?.stats.params ?? 0} />
        <Stat label="UDP clients" value={overview?.stats.udpClients ?? 0} />
        <Stat label="Web sessions" value={overview?.stats.webClients ?? 0} />
        <Stat label="Local users" value={overview?.stats.users ?? 0} />
        <Stat
          label="Flows"
          value={overview?.flows.ok ? 'ready' : overview?.flows.state ?? 'offline'}
        />
      </section>

      <section className="main-apps">
        {overview?.apps.map((app) => {
          const meta = APPS[app.id] ?? APPS.mixer
          const grant = permissions[app.id as keyof AppPermissions] ?? 'none'
          const available = app.available && grant !== 'none'
          return (
            <a
              key={app.id}
              className={`main-app-card${available ? '' : ' is-disabled'}`}
              href={available ? appHref(app.id) : undefined}
              aria-disabled={!available}
              style={{ ['--app-accent' as string]: meta.accent }}
            >
              <span className="main-app-glow" />
              <span className="main-app-kicker">{app.id}</span>
              <strong>{meta.name}</strong>
              <p>{app.description}</p>
              <span className="main-app-foot">
                {available ? `Open ${meta.name} →` : grant === 'none' ? 'No access' : 'Unavailable'}
              </span>
            </a>
          )
        })}
      </section>

      <section className="main-columns">
        <div className="main-panel">
          <div className="main-panel-head">
            <h2>Overview</h2>
            <span>{status?.mode ?? '—'}</span>
          </div>
          <dl className="main-kv">
            <div><dt>Desk</dt><dd>{identity ? `${identity.name} (${identity.model})` : '—'}</dd></div>
            <div><dt>Link</dt><dd>{status?.message ?? '—'}</dd></div>
            <div><dt>Flows</dt><dd>{overview?.flows.ok ? 'Connected' : overview?.flows.message ?? 'offline'}</dd></div>
            <div><dt>Proxy</dt><dd>{status?.state ?? '—'}</dd></div>
          </dl>
        </div>
        <div className="main-panel">
          <div className="main-panel-head">
            <h2>Access</h2>
            <span>{ROLE_LABEL[permissions.mixer === 'admin' ? 'admin' : 'viewer']}</span>
          </div>
          <div className="main-grants">
            {(Object.keys(APPS) as (keyof typeof APPS)[]).map((app) => (
              <div key={app}>
                <span>{APPS[app].name}</span>
                <strong className={`grant grant-${permissions[app]}`}>
                  {permissions[app]}
                </strong>
              </div>
            ))}
          </div>
          <p className="main-hint">
            External identities will receive grants from service-maestro
            assertions. Local roles remain the fallback for standalone installs.
          </p>
        </div>
      </section>
    </>
  )
}

function Users({ onError }: { onError(message: string): void }) {
  const [users, setUsers] = useState<UserEntry[]>([])
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [secret, setSecret] = useState<{ name: string; token: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await request<{ users: UserEntry[] }>('/main/api/users')
      setUsers(response.users)
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : 'Could not load users')
    }
  }, [onError])

  useEffect(() => {
    void load()
  }, [load])

  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      const created = await request<{ user: UserEntry; token: string }>(
        '/main/api/users',
        {
          method: 'POST',
          body: JSON.stringify({ name: name.trim(), role }),
        },
      )
      setSecret({ name: created.user.name, token: created.token })
      setName('')
      await load()
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : 'Could not create user')
    } finally {
      setBusy(false)
    }
  }

  const updateRole = async (user: UserEntry, next: Role) => {
    try {
      await request(`/main/api/users/${encodeURIComponent(user.name)}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: next }),
      })
      await load()
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : 'Could not update user')
    }
  }

  const rotate = async (user: UserEntry) => {
    try {
      const response = await request<{ token?: string }>(
        `/main/api/users/${encodeURIComponent(user.name)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ rotateToken: true }),
        },
      )
      if (response.token) setSecret({ name: user.name, token: response.token })
      await load()
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : 'Could not rotate token')
    }
  }

  const remove = async (user: UserEntry) => {
    if (!window.confirm(`Delete local user ${user.name}?`)) return
    try {
      await request(`/main/api/users/${encodeURIComponent(user.name)}`, {
        method: 'DELETE',
      })
      await load()
    } catch (problem) {
      onError(problem instanceof Error ? problem.message : 'Could not delete user')
    }
  }

  return (
    <section className="main-admin">
      <div className="main-section-head">
        <div>
          <p className="main-eyebrow">Access</p>
          <h1>Users</h1>
          <p>Local tokens for standalone installs. External identities will be read-only here.</p>
        </div>
      </div>

      <div className="main-panel">
        <div className="main-panel-head">
          <h2>Add local user</h2>
          <span>Admin</span>
        </div>
        <form className="main-user-form" onSubmit={create}>
          <label>
            Name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="foh"
              autoComplete="off"
            />
          </label>
          <label>
            Role
            <select value={role} onChange={(event) => setRole(event.target.value as Role)}>
              {ROLES.map((item) => (
                <option key={item} value={item}>
                  {ROLE_LABEL[item]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="main-primary" disabled={busy || !name.trim()}>
            {busy ? 'Creating…' : 'Create user'}
          </button>
        </form>
        {secret ? (
          <div className="main-secret">
            <strong>Token for {secret.name}</strong>
            <code>{secret.token}</code>
            <span>Copy it now; it will not be shown again.</span>
            <button type="button" onClick={() => setSecret(null)}>
              Dismiss
            </button>
          </div>
        ) : null}
      </div>

      <div className="main-panel">
        <div className="main-panel-head">
          <h2>Local users</h2>
          <span>{users.length}</span>
        </div>
        <div className="main-table-wrap">
          <table className="main-table">
            <thead>
              <tr><th>Name</th><th>Role</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.name}>
                  <td>{user.name}</td>
                  <td>
                    <select value={user.role} onChange={(event) => void updateRole(user, event.target.value as Role)}>
                      {ROLES.map((item) => (
                        <option key={item} value={item}>{ROLE_LABEL[item]}</option>
                      ))}
                    </select>
                  </td>
                  <td className="main-actions">
                    <button type="button" onClick={() => void rotate(user)}>Rotate token</button>
                    <button type="button" className="is-danger" onClick={() => void remove(user)}>Delete</button>
                  </td>
                </tr>
              ))}
              {users.length === 0 ? (
                <tr><td colSpan={3}>No users.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function SettingsPanel({ onError }: { onError(message: string): void }) {
  const [settings, setSettings] = useState<Settings | null>(null)

  useEffect(() => {
    request<Settings>('/main/api/settings')
      .then(setSettings)
      .catch((problem) => onError(problem instanceof Error ? problem.message : 'Could not load settings'))
  }, [onError])

  if (!settings) return <div className="main-empty">Loading settings…</div>

  return (
    <section className="main-admin">
      <div className="main-section-head">
        <div>
          <p className="main-eyebrow">Configuration</p>
          <h1>Settings</h1>
          <p>
            Runtime summary. File-level changes belong in{' '}
            <code>mixer-maestro.config.json</code> until the settings editor lands.
          </p>
        </div>
      </div>

      <div className="main-columns">
        <div className="main-panel">
          <div className="main-panel-head"><h2>Desk</h2><span>{settings.desk.mode}</span></div>
          <dl className="main-kv">
            <div><dt>Host</dt><dd>{settings.desk.host || 'demo'}</dd></div>
            <div><dt>Port</dt><dd>{settings.desk.port}</dd></div>
            <div><dt>Default role</dt><dd>{settings.defaultRole}</dd></div>
            <div><dt>Log level</dt><dd>{settings.logLevel}</dd></div>
          </dl>
        </div>
        <div className="main-panel">
          <div className="main-panel-head"><h2>Network</h2><span>One port</span></div>
          <dl className="main-kv">
            <div><dt>Web</dt><dd>{settings.web.host}:{settings.web.port}</dd></div>
            <div><dt>OSC</dt><dd>{settings.osc.host}:{settings.osc.port}</dd></div>
            <div><dt>Meter banks</dt><dd>{settings.meterBanks.join(', ')}</dd></div>
            <div><dt>Client TTL</dt><dd>{settings.clientTtlSeconds}s</dd></div>
          </dl>
        </div>
      </div>

      <div className="main-panel">
        <div className="main-panel-head"><h2>Authentication</h2><span>Roadmap</span></div>
        <div className="main-auth-grid">
          <AuthCard title="Local tokens" active message="Active — managed above." />
          <AuthCard title="Passkeys" active={settings.auth.passkeys.enabled} message={settings.auth.passkeys.message} />
          <AuthCard title="OAuth2 / OIDC" active={settings.auth.oauth2.enabled} message={settings.auth.oauth2.message} />
          <AuthCard title="Service-maestro embed" active={settings.auth.external.enabled} message={settings.auth.external.message} />
        </div>
      </div>

      <div className="main-panel">
        <div className="main-panel-head"><h2>ACL</h2><span>{settings.acl.length} rules</span></div>
        <div className="main-table-wrap">
          <table className="main-table">
            <thead><tr><th>CIDR</th><th>Role</th><th>Label</th></tr></thead>
            <tbody>
              {settings.acl.map((rule) => (
                <tr key={rule.cidr}><td className="mono">{rule.cidr}</td><td>{ROLE_LABEL[rule.role]}</td><td>{rule.label}</td></tr>
              ))}
              {settings.acl.length === 0 ? <tr><td colSpan={3}>Default role only.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function AuthCard({ title, active, message }: { title: string; active: boolean; message: string }) {
  return (
    <div className={`main-auth-card${active ? ' is-on' : ''}`}>
      <span>{active ? 'Enabled' : 'Planned'}</span>
      <strong>{title}</strong>
      <p>{message}</p>
    </div>
  )
}

function RetryBadge({
  retry,
}: {
  retry: { attempt: number; delayMs: number; nextRetryAt: number }
}) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const remaining = Math.max(0, Math.ceil((retry.nextRetryAt - now) / 1000))
  return (
    <span className="main-retry">
      Retry {retry.attempt} in {remaining}s
    </span>
  )
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="main-stat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function Brand() {
  return (
    <div className="main-brand">
      <span className="main-mark" aria-hidden="true"><i /><i /><i /></span>
      <div><strong>Mixer Maestro</strong><span>X32+ control suite</span></div>
    </div>
  )
}
