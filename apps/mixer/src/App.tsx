import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ROLE_LABEL,
  type ParamArg,
  type SessionInfo,
} from '../../../packages/core/xremote.ts'
import { api, ApiError } from './api.ts'
import { AccessView } from './components/AccessView.tsx'
import { ConsoleView } from './components/ConsoleView.tsx'
import { Login } from './components/Login.tsx'
import { MixerView } from './components/MixerView.tsx'
import { RoutingView } from './components/RoutingView.tsx'
import { ScenesView } from './components/ScenesView.tsx'
import { useProxy } from './useProxy.ts'
import { FlowsProvider } from './flows/FlowsContext.tsx'

type View = 'mixer' | 'routing' | 'scenes' | 'access' | 'console'

interface Toast {
  id: number
  message: string
  kind: 'error' | 'warn' | 'info'
}

let toastID = 0

function stripTokenFromUrl(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('token')) return
  url.searchParams.delete('token')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

export default function App() {
  const [session, setSession] = useState<SessionInfo | null | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    const loadSession = async () => {
      try {
        const next = await api.session()
        if (!cancelled) setSession(next)
      } catch {
        if (!cancelled) setSession(null)
      }
    }
    const applyAssertion = async (token: string, fromUrl: boolean) => {
      try {
        const next = await api.assertion(token)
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
        <p>Contacting Mixer Maestro Proxy…</p>
      </div>
    )
  }

  if (session === null) {
    return (
      <Login
        onLogin={async (token) => {
          const next = await api.login(token)
          setSession(next)
        }}
      />
    )
  }

  return (
    <Shell
      session={session}
      onLogout={async () => {
        try {
          await api.logout()
        } finally {
          setSession(null)
        }
      }}
      onAuthLost={() => setSession(null)}
    />
  )
}

function Shell({
  session,
  onLogout,
  onAuthLost,
}: {
  session: SessionInfo
  onLogout(): Promise<void>
  onAuthLost(): void
}) {
  const stream = useProxy(session, onAuthLost)
  const {
    params,
    meters,
    status,
    clients,
    policy,
    role,
    connected,
    error,
    applyParam,
    clearError,
  } = stream
  const [view, setView] = useState<View>('mixer')
  const [toast, setToast] = useState<Toast | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const throttles = useRef(
    new Map<
      string,
      { last: number; timer: number | null; args: ParamArg[] | null }
    >(),
  )

  const notify = useCallback(
    (message: string, kind: 'error' | 'warn' | 'info' = 'error') => {
      setToast({ id: (toastID += 1), message, kind })
    },
    [],
  )

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 6000)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!error) return
    notify(error, 'error')
    clearError()
  }, [error, notify, clearError])

  useEffect(() => {
    if (role !== 'admin' && (view === 'access' || view === 'console')) {
      setView('mixer')
    }
  }, [role, view])

  useEffect(() => {
    const timers = throttles.current
    return () => {
      for (const entry of timers.values()) {
        if (entry.timer) window.clearTimeout(entry.timer)
      }
      timers.clear()
    }
  }, [])

  const embedded =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('embed') === '1'
  const ready = status?.state === 'ready'
  const canMix = (role === 'operator' || role === 'admin') && ready
  const flowsHref = import.meta.env.DEV
    ? '/'
    : '/flows/'
  const mainHref = import.meta.env.DEV ? '/main.html' : '/'

  const reloadParam = useCallback(
    async (address: string) => {
      try {
        const response = await api.osc({ address, query: true })
        if (response.entry) applyParam(response.entry.address, response.entry.args)
      } catch {
        // The address may not be queryable (an action rather than a parameter).
      }
    },
    [applyParam],
  )

  const sendNow = useCallback(
    async (address: string, args: ParamArg[]) => {
      try {
        await api.osc({ address, args })
      } catch (problem) {
        if (problem instanceof ApiError && problem.status === 401) {
          onAuthLost()
          return
        }
        notify(
          problem instanceof Error ? problem.message : 'Could not send OSC',
          problem instanceof ApiError && problem.status === 403 ? 'warn' : 'error',
        )
        void reloadParam(address)
      }
    },
    [notify, onAuthLost, reloadParam],
  )

  const sendParam = useCallback(
    (address: string, args: ParamArg[], immediate = false) => {
      if (!canMix) {
        notify('This session is view-only.', 'warn')
        return
      }

      applyParam(address, args)
      if (!ready) return

      if (immediate) {
        const entry = throttles.current.get(address)
        if (entry?.timer) window.clearTimeout(entry.timer)
        throttles.current.delete(address)
        void sendNow(address, args)
        return
      }

      const now = Date.now()
      const entry = throttles.current.get(address)
      if (!entry) {
        throttles.current.set(address, { last: now, timer: null, args: null })
        void sendNow(address, args)
        return
      }

      entry.args = args
      if (entry.timer) return

      const wait = Math.max(0, 55 - (now - entry.last))
      if (wait === 0) {
        entry.last = now
        entry.args = null
        void sendNow(address, args)
        return
      }

      entry.timer = window.setTimeout(() => {
        entry.timer = null
        entry.last = Date.now()
        const pending = entry.args
        entry.args = null
        if (pending) void sendNow(address, pending)
      }, wait)
    },
    [applyParam, canMix, notify, ready, sendNow],
  )

  const refresh = async () => {
    if (refreshing || status?.refresh?.running) return
    setRefreshing(true)
    try {
      const result = await api.refresh()
      notify(result.message, result.started ? 'info' : 'warn')
    } catch (problem) {
      notify(problem instanceof Error ? problem.message : 'Refresh failed')
    } finally {
      setRefreshing(false)
    }
  }

  const stateLabel = !connected && status
    ? 'Reconnecting'
    : status?.mode === 'demo' && ready
      ? 'Demo'
      : status?.state === 'ready'
        ? 'Live'
        : status?.state === 'connecting'
          ? 'Connecting'
          : status?.state === 'error'
            ? 'Offline'
            : 'Starting'

  const viewTitle: Record<View, string> = {
    mixer: 'Mix surface',
    routing: 'Routing',
    scenes: 'Scenes',
    access: 'Clients & access',
    console: 'OSC console',
  }

  return (
    <FlowsProvider>
    <div className={`xapp${embedded ? ' is-embedded' : ''}`}>
      <aside className="rail">
        <a
          className="rail-brand"
          href={mainHref}
          title="Mixer Maestro main menu"
          aria-label="Mixer Maestro main menu"
        >
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div>
            <strong>Mixer</strong>
            <span>Maestro</span>
          </div>
        </a>

        <nav className="rail-nav" aria-label="Main">
          <NavButton
            id="mixer"
            label="Mixer"
            view={view}
            setView={setView}
            icon="sliders"
          />
          <NavButton
            id="routing"
            label="Routing"
            view={view}
            setView={setView}
            icon="route"
          />
          <NavButton
            id="scenes"
            label="Scenes"
            view={view}
            setView={setView}
            icon="scenes"
          />
          {role === 'admin' ? (
            <>
              <span className="rail-separator" />
              <NavButton
                id="access"
                label="Access"
                view={view}
                setView={setView}
                icon="users"
              />
              <NavButton
                id="console"
                label="Console"
                view={view}
                setView={setView}
                icon="terminal"
              />
            </>
          ) : null}
        </nav>

        <div className="rail-foot">
          <a className="rail-link" href={mainHref} title="Mixer Maestro main menu">
            ← Main menu
          </a>
          <a
            className="rail-link"
            href={flowsHref}
            title="Open the signal-flow explorer"
          >
            Flows ↗
          </a>
          <div className={`role-badge role-${role}`} title={ROLE_LABEL[role]}>
            {ROLE_LABEL[role]}
          </div>
          <div className="rail-user">
            <span>{session.user}</span>
            <button type="button" className="link-button" onClick={() => void onLogout()}>
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-title">
            <p className="eyebrow">{viewTitle[view]}</p>
            <h1>{status?.identity?.name ?? 'X32'}</h1>
            <span className="topbar-sub">
              {status?.identity
                ? `${status.identity.model} · firmware ${status.identity.firmware || '—'}`
                : status?.message ?? 'Waiting for the desk'}
            </span>
          </div>

          <div className="topbar-meta">
            <span className={`status-pill ${connected ? 'is-connected' : ''}`}>
              <i
                className={`status-dot state-${connected ? (status?.state ?? 'offline') : 'offline'}`}
              />
              {stateLabel}
              <small>{status?.host || 'demo'}</small>
            </span>
            <div className="meta-stat">
              <span>Params</span>
              <strong>{status?.params ?? 0}</strong>
            </div>
            <div className="meta-stat">
              <span>UDP clients</span>
              <strong>{status?.udpClients ?? 0}</strong>
            </div>
            <button
              type="button"
              className="ghost"
              disabled={role !== 'admin' || !ready || refreshing || status?.refresh?.running}
              onClick={() => void refresh()}
              title={role === 'admin' ? 'Re-read every parameter' : 'Admin only'}
            >
              {status?.refresh?.running || refreshing ? 'Reading…' : 'Refresh'}
            </button>
          </div>
        </header>

        {status?.refresh?.running ? (
          <div className="progress">
            <span
              style={{
                width: `${Math.round(
                  ((status.refresh.done ?? 0) / Math.max(1, status.refresh.total)) *
                    100,
                )}%`,
              }}
            />
          </div>
        ) : null}

        {status && !ready ? (
          <div className="connection-banner">
            <span className={`status-dot state-${status.state}`} />
            <strong>{stateLabel}</strong>
            <span>{status.message}</span>
            {role === 'admin' && status.state === 'error' ? (
              <button
                type="button"
                className="ghost"
                onClick={() => setView('access')}
              >
                Reconnect
              </button>
            ) : null}
          </div>
        ) : null}

        <main className="content">
          {view === 'mixer' ? (
            <MixerView
              params={params}
              meters={meters}
              role={role}
              ready={ready}
              send={sendParam}
            />
          ) : null}
          {view === 'routing' ? (
            <RoutingView
              params={params}
              role={role}
              ready={ready}
              send={sendParam}
            />
          ) : null}
          {view === 'scenes' ? (
            <ScenesView
              params={params}
              role={role}
              ready={ready}
              send={sendParam}
            />
          ) : null}
          {view === 'access' && role === 'admin' ? (
            <AccessView
              clients={clients}
              policy={policy}
              status={status}
              notify={notify}
            />
          ) : null}
          {view === 'console' && role === 'admin' ? (
            <ConsoleView params={params} notify={notify} />
          ) : null}
        </main>
      </div>

      {toast ? (
        <div className={`toast toast-${toast.kind}`} role="status">
          <span>{toast.message}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss"
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
    </FlowsProvider>
  )
}

function NavButton({
  id,
  label,
  view,
  setView,
  icon,
}: {
  id: View
  label: string
  view: View
  setView(view: View): void
  icon: 'sliders' | 'route' | 'scenes' | 'users' | 'terminal'
}) {
  return (
    <button
      type="button"
      className={`rail-button${view === id ? ' is-active' : ''}`}
      onClick={() => setView(id)}
      aria-current={view === id ? 'page' : undefined}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  )
}

function Icon({
  name,
}: {
  name: 'sliders' | 'route' | 'scenes' | 'users' | 'terminal'
}) {
  const paths: Record<string, React.ReactNode> = {
    sliders: (
      <>
        <path d="M6 4v16M12 4v16M18 4v16" />
        <circle cx="6" cy="9" r="2" />
        <circle cx="12" cy="15" r="2" />
        <circle cx="18" cy="7" r="2" />
      </>
    ),
    route: (
      <>
        <path d="M4 7h8a4 4 0 0 1 4 4v2a4 4 0 0 0 4 4h0" />
        <path d="M16 4l3 3-3 3" />
        <path d="M4 17h4" />
      </>
    ),
    scenes: (
      <>
        <rect x="5" y="4" width="14" height="16" rx="2" />
        <path d="M9 4v16M8 8h1M8 12h1M8 16h1" />
      </>
    ),
    users: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3 20a6 6 0 0 1 12 0" />
        <path d="M16 5a3 3 0 0 1 0 6M17 13a5 5 0 0 1 4 5" />
      </>
    ),
    terminal: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 9l3 3-3 3M13 15h4" />
      </>
    ),
  }

  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}
