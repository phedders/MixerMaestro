import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { graphToDot } from '../../../packages/core/dot.ts'
import type {
  ConnectionVia,
  DiscoveredConsole,
  EdgeKind,
  ScanResult,
  Section,
  ProxyStatus,
} from '../../../packages/core/types.ts'
import { DetailsPanel } from './components/DetailsPanel.tsx'
import { FilterPanel } from './components/FilterPanel.tsx'
import { FlowGraphView, type FlowGraphHandle } from './components/FlowGraph.tsx'
import { IoConfigPage } from './components/IoConfigPage.tsx'
import { filterGraph } from './lib/filters.ts'
import {
  applyIoConfig,
  createDefaultIoConfig,
  normalizeIoConfig,
  type IoConfig,
} from './lib/io.ts'
import { EDGE_KINDS, SECTIONS } from './lib/layout.ts'
import { useActiveNodeIds } from './lib/activityStore.ts'
import { useBridge } from './lib/useBridge.ts'
import { flowsUrl, MAIN_HREF } from './lib/base.ts'

function downloadText(text: string, filename: string, type: string) {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

const STATE_LABELS: Record<string, string> = {
  idle: 'Offline',
  connecting: 'Connecting',
  downloading: 'Reading',
  ready: 'Ready',
  error: 'Error',
}

function loadSpread(): number {
  try {
    const stored = Number(window.localStorage.getItem('x32-layout-spread-v2'))
    if (Number.isFinite(stored) && stored > 0) {
      return Math.max(1, Math.min(4, stored))
    }
    // Keep a deliberate spread from the old 1.00–2.50 control, but move the
    // old default (1) to the new default (2).
    const legacy = Number(window.localStorage.getItem('x32-layout-spread'))
    if (Number.isFinite(legacy) && legacy > 1) {
      return Math.max(1, Math.min(4, legacy))
    }
    return 2
  } catch {
    return 2
  }
}

function loadIoConfig(): IoConfig {
  try {
    const stored = window.localStorage.getItem('x32-io-names')
    return stored ? normalizeIoConfig(JSON.parse(stored)) : createDefaultIoConfig()
  } catch {
    return createDefaultIoConfig()
  }
}

function App() {
  const { status, graph, progress, error, send, connectionId } = useBridge()
  const live = status.mode === 'live' && status.state === 'ready'
  const graphRef = useRef<FlowGraphHandle>(null)

  const [view, setView] = useState<'flow' | 'io'>(() =>
    new URLSearchParams(window.location.search).get('view') === 'io'
      ? 'io'
      : 'flow',
  )
  const [sections, setSections] = useState<Section[]>(SECTIONS)
  const [kinds, setKinds] = useState<EdgeKind[]>(EDGE_KINDS)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectionCleared, setSelectionCleared] = useState(false)
  const initialParams = new URLSearchParams(window.location.search)
  const embedded = initialParams.get('embed') === '1'
  const [focusId, setFocusId] = useState<string | null>(() =>
    initialParams.get('focus'),
  )
  const [chainId, setChainId] = useState<string | null>(() =>
    initialParams.get('chain'),
  )
  const [showValues, setShowValues] = useState(true)
  const [showSilent, setShowSilent] = useState(false)
  const [showMuted, setShowMuted] = useState(false)
  const [showMeters, setShowMeters] = useState(false)
  const [activeFlows, setActiveFlows] = useState(false)
  const [activeWindow, setActiveWindow] = useState(10)
  const [dcaLayer, setDcaLayer] = useState(false)
  const [spread, setSpread] = useState(loadSpread)
  const [zen, setZen] = useState(embedded)
  const [maximized, setMaximized] = useState(false)
  const [activeDcaId, setActiveDcaId] = useState<number | null>(null)
  const [ioConfig, setIoConfig] = useState<IoConfig>(loadIoConfig)
  const [host, setHost] = useState(() => {
    return window.localStorage.getItem('x32-host') ?? '192.168.1.100'
  })
  const [connectionVia, setConnectionVia] = useState<ConnectionVia>(() =>
    window.localStorage.getItem('x32-via') === 'direct' ? 'direct' : 'proxy',
  )
  const [proxyStatus, setProxyStatus] = useState<ProxyStatus | null>(null)
  const autoProxyTried = useRef(false)
  const wasActiveFlows = useRef(false)
  const autoMeters = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pendingFile = useRef<File | null>(null)
  const [sceneChoices, setSceneChoices] = useState<string[] | null>(null)
  const [selectedScene, setSelectedScene] = useState('')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanResult, setScanResult] = useState<ScanResult | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)

  useEffect(() => {
    window.localStorage.setItem('x32-io-names', JSON.stringify(ioConfig))
  }, [ioConfig])

  useEffect(() => {
    window.localStorage.setItem('x32-via', connectionVia)
  }, [connectionVia])

  useEffect(() => {
    window.localStorage.setItem('x32-layout-spread-v2', String(spread))
  }, [spread])

  useEffect(() => {
    if (!maximized) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMaximized(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [maximized])

  useEffect(() => {
    if (!embedded) return
    window.parent.postMessage(
      { type: 'mixer-maestro:flows-chrome', maximized },
      window.location.origin,
    )
  }, [embedded, maximized])

  useEffect(() => {
    let cancelled = false

    const check = async () => {
      try {
        const response = await fetch(flowsUrl('/api/proxy'), { cache: 'no-store' })
        const data = (await response.json()) as ProxyStatus
        if (!cancelled) setProxyStatus(data)
      } catch {
        if (!cancelled) {
          setProxyStatus({
            reachable: false,
            error: 'Could not reach Proxy status endpoint',
          })
        }
      }
    }

    void check()
    const timer = window.setInterval(check, 3000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (autoProxyTried.current) return
    if (connectionVia !== 'proxy') return
    if (!proxyStatus?.reachable || proxyStatus.state !== 'ready') return
    if (status.state !== 'idle' && status.state !== 'error') return
    autoProxyTried.current = true
    send({ type: 'connect', mode: 'live', via: 'proxy' })
  }, [connectionVia, proxyStatus, send, status.state])

  useEffect(() => {
    if (activeFlows && !wasActiveFlows.current) {
      wasActiveFlows.current = true
      if (!showMeters) {
        autoMeters.current = true
        setShowMeters(true)
      }
    } else if (!activeFlows && wasActiveFlows.current) {
      wasActiveFlows.current = false
      if (autoMeters.current) {
        autoMeters.current = false
        setShowMeters(false)
      }
    }
  }, [activeFlows, showMeters])

  useEffect(() => {
    send({
      type: 'metering',
      enabled:
        (showMeters || activeFlows) &&
        status.mode === 'live' &&
        status.state === 'ready',
    })
  }, [
    showMeters,
    activeFlows,
    status.mode,
    status.state,
    connectionId,
    send,
  ])

  const namedGraph = useMemo(
    () => (graph ? applyIoConfig(graph, ioConfig) : null),
    [graph, ioConfig],
  )

  const activeFocusId =
    namedGraph && focusId && namedGraph.nodes.some((node) => node.id === focusId)
      ? focusId
      : null
  const activeChainId =
    namedGraph && chainId && namedGraph.nodes.some((node) => node.id === chainId)
      ? chainId
      : null
  const activeFilter = activeFlows && live
  const activeIds = useActiveNodeIds(activeWindow, activeFilter)

  const activeDca =
    namedGraph &&
    activeDcaId &&
    namedGraph.dcas.some((dca) => dca.id === activeDcaId)
      ? activeDcaId
      : null

  const visible = useMemo(() => {
    if (!namedGraph) return { nodes: [], edges: [] }
    return filterGraph(namedGraph, {
      sections,
      kinds,
      focusId: activeFocusId,
      chainId: activeChainId,
      showSilent,
      showMuted,
      activeOnly: activeFilter,
      activeIds,
    })
  }, [
    namedGraph,
    sections,
    kinds,
    activeFocusId,
    activeChainId,
    showSilent,
    showMuted,
    activeFilter,
    activeIds,
  ])

  const activeSelectedId = selectionCleared
    ? null
    : namedGraph &&
        selectedId &&
        namedGraph.nodes.some((node) => node.id === selectedId)
      ? selectedId
      : (namedGraph?.nodes.find((node) => node.section === 'main')?.id ??
        namedGraph?.nodes[0]?.id ??
        null)

  const selectedNode =
    namedGraph?.nodes.find((node) => node.id === activeSelectedId) ?? null
  const focusNode =
    namedGraph?.nodes.find((node) => node.id === activeFocusId) ?? null
  const chainNode =
    namedGraph?.nodes.find((node) => node.id === activeChainId) ?? null

  function selectNode(id: string) {
    setSelectedId(id)
    setSelectionCleared(false)
  }

  function clearSelection() {
    setSelectedId(null)
    setSelectionCleared(true)
  }

  function toggleSection(section: Section) {
    setSections((current) =>
      current.includes(section)
        ? current.filter((item) => item !== section)
        : [...current, section],
    )
  }

  function toggleKind(kind: EdgeKind) {
    setKinds((current) =>
      current.includes(kind)
        ? current.filter((item) => item !== kind)
        : [...current, kind],
    )
  }

  function resetFilters() {
    setSections(SECTIONS)
    setKinds(EDGE_KINDS)
    setFocusId(null)
    setChainId(null)
    setShowValues(true)
    setShowSilent(false)
    setShowMuted(false)
    setShowMeters(false)
    setActiveFlows(false)
    setDcaLayer(false)
    setActiveDcaId(null)
    setSpread(1)
  }

  function connectLive(target?: string) {
    setImportError(null)
    setScanError(null)
    setScanResult(null)
    cancelImport()

    if (!target && connectionVia === 'proxy') {
      send({ type: 'connect', mode: 'live', via: 'proxy' })
      return
    }

    const value = (target ?? host).trim()
    if (!value) return
    if (target) setConnectionVia('direct')
    setHost(value)
    window.localStorage.setItem('x32-host', value)
    send({ type: 'connect', mode: 'live', host: value, via: 'direct' })
  }

  async function scanNetwork() {
    if (connectionVia === 'proxy') return
    setScanning(true)
    setScanError(null)
    setScanResult(null)

    try {
      const response = await fetch(flowsUrl('/api/scan'))
      const data = (await response.json()) as ScanResult & { error?: string }
      if (!response.ok || data.error) {
        throw new Error(data.error ?? `Scan failed (${response.status})`)
      }
      setScanResult(data)
    } catch (error) {
      setScanError(
        error instanceof Error ? error.message : 'Could not scan the network',
      )
    } finally {
      setScanning(false)
    }
  }

  function connectDiscovered(console: DiscoveredConsole) {
    setScanResult(null)
    connectLive(console.host)
  }

  function loadDemo() {
    setFocusId(null)
    setChainId(null)
    setImportError(null)
    setScanError(null)
    setScanResult(null)
    cancelImport()
    send({ type: 'connect', mode: 'demo' })
  }

  function disconnectLive() {
    setImportError(null)
    setScanError(null)
    send({ type: 'disconnect' })
  }

  const connected = live
  const demoActive =
    status.mode === 'demo' &&
    (status.state === 'ready' ||
      status.state === 'connecting' ||
      status.state === 'downloading')
  const switchReady =
    proxyStatus?.reachable === true && proxyStatus.state === 'ready'
  const switchState = !proxyStatus
    ? 'checking'
    : proxyStatus.reachable
      ? (proxyStatus.state ?? 'offline')
      : 'offline'
  const switchSummary = !proxyStatus
    ? 'Checking Proxy…'
    : !proxyStatus.reachable
      ? 'Proxy is not running'
      : proxyStatus.state === 'ready'
        ? `Ready · ${proxyStatus.params ?? 0} params${
            proxyStatus.mode === 'demo' ? ' · demo desk' : ''
          }`
        : proxyStatus.state === 'connecting'
          ? 'Proxy is connecting to the desk…'
          : proxyStatus.state === 'error'
            ? `Proxy error${proxyStatus.message ? `: ${proxyStatus.message}` : ''}`
            : 'Proxy is offline'
  const selectedVia: ConnectionVia =
    status.mode === 'live' && status.state !== 'idle' && status.via
      ? status.via
      : connectionVia

  function connectViaSwitch() {
    setConnectionVia('proxy')
    send({ type: 'connect', mode: 'live', via: 'proxy' })
  }

  async function importFile(file: File, scene?: string) {
    setImporting(true)
    setImportError(null)

    try {
      const params = new URLSearchParams({ name: file.name })
      if (scene) params.set('scene', scene)

      const response = await fetch(flowsUrl(`/api/import?${params}`), {
        method: 'POST',
        body: file,
      })
      const data = (await response.json()) as {
        ok?: boolean
        needsScene?: boolean
        scenes?: string[]
        error?: string
        scene?: string
      }

      if (!response.ok || data.error) {
        throw new Error(data.error ?? `Import failed (${response.status})`)
      }

      if (data.needsScene && data.scenes) {
        pendingFile.current = file
        setSceneChoices(data.scenes)
        setSelectedScene(data.scenes[0] ?? '')
        return
      }

      pendingFile.current = null
      setSceneChoices(null)
      setFocusId(null)
      setChainId(null)
      setSelectedId(null)
      setSelectionCleared(false)
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : 'Could not import that file',
      )
    } finally {
      setImporting(false)
    }
  }

  function cancelImport() {
    pendingFile.current = null
    setSceneChoices(null)
  }

  function exportDot() {
    if (!namedGraph) return
    const visibleGraph = {
      ...namedGraph,
      nodes: visible.nodes,
      edges: visible.edges,
    }
    downloadText(
      graphToDot(visibleGraph, {
        values: showValues,
        title: `${namedGraph.console.name || 'X32'} — signal flow`,
      }),
      'flows.dot',
      'text/vnd.graphviz',
    )
  }

  const progressPercent =
    progress && progress.total > 0
      ? Math.round((progress.done / progress.total) * 100)
      : null

  return (
    <div
      className={`app${embedded ? ' is-embedded' : ''}${
        maximized ? ' is-maximized' : ''
      }`}
    >
      <header className="topbar">
        <a
          className="brand"
          href={MAIN_HREF}
          title="Mixer Maestro main menu"
          aria-label="Mixer Maestro main menu"
        >
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div>
            <h1>Mixer Maestro</h1>
            <p>Flows — signal-flow explorer for Behringer X32 / Midas M32</p>
          </div>
        </a>

        <nav className="view-tabs" aria-label="View">
          <button
            type="button"
            className={view === 'flow' ? 'is-active' : ''}
            aria-pressed={view === 'flow'}
            onClick={() => setView('flow')}
          >
            Flow
          </button>
          <button
            type="button"
            className={view === 'io' ? 'is-active' : ''}
            aria-pressed={view === 'io'}
            onClick={() => setView('io')}
          >
            I/O names
          </button>
        </nav>

        <div className="topbar-actions">
          <span className={`status-pill ${status.state}`}>
            <i className="dot" aria-hidden="true" />
            {status.state === 'ready' && status.mode === 'live'
              ? 'Live'
              : (STATE_LABELS[status.state] ?? status.state)}
          </span>
          {view === 'flow' ? (
            <>
              <button
                type="button"
                className="ghost-button"
                onClick={() => send({ type: 'refresh' })}
                disabled={!namedGraph}
              >
                Refresh
              </button>
              <button
                type="button"
                className="ghost-button"
                onClick={exportDot}
                disabled={!namedGraph || visible.nodes.length === 0}
              >
                Export DOT
              </button>
              <button
                type="button"
                className="ghost-button"
                onClick={() => graphRef.current?.exportSvg()}
                disabled={!namedGraph}
              >
                Export SVG
              </button>
            </>
          ) : null}
        </div>
      </header>

      <section className="console-bar">
        <div className="status-block">
          <span className={`status-led ${status.state}`} aria-hidden="true" />
          <div>
            <strong>
              {namedGraph
                ? `${namedGraph.console.name} · ${namedGraph.console.model}`
                : (STATE_LABELS[status.state] ?? status.state)}
            </strong>
            <span>{status.message}</span>
          </div>
          {status.via === 'proxy' ? (
            <span
              className={`via-chip ${
                proxyStatus && !proxyStatus.reachable ? 'lost' : ''
              }`}
              title="One desk connection shared by Proxy"
            >
              <i aria-hidden="true" />
              via Proxy
            </span>
          ) : null}
        </div>

        {progressPercent !== null ? (
          <div className="progress" aria-label="Parameter download progress">
            <span className="progress-track">
              <span
                className="progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </span>
            <span className="progress-label">
              {progress?.done} / {progress?.total}
            </span>
          </div>
        ) : null}

        <form
          className="connect-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (!connected) connectLive()
          }}
        >
          <div className="via-toggle" role="group" aria-label="Connection source">
            <button
              type="button"
              className={selectedVia === 'direct' ? 'is-active' : ''}
              aria-pressed={selectedVia === 'direct'}
              disabled={connected}
              onClick={() => setConnectionVia('direct')}
            >
              Direct
            </button>
            <button
              type="button"
              className={`via-switch ${
                selectedVia === 'proxy' ? 'is-active' : ''
              } ${switchReady ? 'is-ready' : ''}`}
              aria-pressed={selectedVia === 'proxy'}
              disabled={connected}
              onClick={() => setConnectionVia('proxy')}
              title={switchSummary}
            >
              <i className={`switch-dot ${switchState}`} aria-hidden="true" />
              Proxy
            </button>
          </div>

          {selectedVia === 'direct' ? (
            <input
              className="host-input"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder="192.168.1.100"
              aria-label="Console IP address"
              spellCheck={false}
            />
          ) : (
            <div
              className={`switch-target ${switchState}`}
              title={proxyStatus?.error ?? switchSummary}
            >
              <i
                className={`switch-dot ${switchState}`}
                aria-hidden="true"
              />
              <span>{switchSummary}</span>
              {proxyStatus?.url ? (
                <a
                  className="switch-open"
                  href={proxyStatus.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open
                </a>
              ) : null}
            </div>
          )}

          {connected ? (
            <button
              type="button"
              className="ghost-button disconnect-button"
              onClick={disconnectLive}
            >
              Disconnect
            </button>
          ) : (
            <button
              type="submit"
              className={
                selectedVia === 'proxy'
                  ? switchReady
                    ? 'primary-button switch-glow'
                    : 'ghost-button'
                  : demoActive
                    ? 'ghost-button'
                    : 'primary-button'
              }
              disabled={selectedVia === 'proxy' && !switchReady}
              title={
                selectedVia === 'proxy' && !switchReady
                  ? switchSummary
                  : undefined
              }
            >
              {selectedVia === 'proxy' ? 'Connect via Proxy' : 'Connect'}
            </button>
          )}
          <button
            type="button"
            className={demoActive ? 'primary-button' : 'ghost-button'}
            aria-pressed={demoActive}
            onClick={loadDemo}
          >
            Demo
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
          >
            {importing ? 'Reading…' : 'Open scene'}
          </button>
          {selectedVia === 'direct' ? (
            <button
              type="button"
              className="ghost-button"
              onClick={() => void scanNetwork()}
              disabled={scanning}
              title="Broadcast /xinfo on every local network"
            >
              {scanning ? 'Scanning…' : 'Scan'}
            </button>
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            accept=".scn,.zip"
            className="file-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void importFile(file)
            }}
          />
        </form>
      </section>

      {scanResult || scanError ? (
        <section className="scan-panel" aria-label="Network scan results">
          <div className="scan-head">
            <div>
              <strong>
                {scanError
                  ? 'Network scan failed'
                  : `${scanResult?.consoles.length ?? 0} console${
                      scanResult?.consoles.length === 1 ? '' : 's'
                    } found`}
              </strong>
              <span>
                {scanError
                  ? scanError
                  : `Scanned ${
                      scanResult && scanResult.networks.length > 0
                        ? scanResult.networks.join(', ')
                        : 'the local broadcast domain'
                    }`}
              </span>
            </div>
            <button
              type="button"
              className="ghost-button"
              onClick={() => {
                setScanResult(null)
                setScanError(null)
              }}
            >
              Dismiss
            </button>
          </div>

          {scanResult && scanResult.consoles.length > 0 ? (
            <ul className="scan-list">
              {scanResult.consoles.map((console) => (
                <li key={`${console.host}-${console.name}`}>
                  <button
                    type="button"
                    className="scan-row"
                    onClick={() => connectDiscovered(console)}
                  >
                    <span className="scan-name">{console.name}</span>
                    <span className="scan-model">
                      {console.model}
                      {console.firmware ? ` · fw ${console.firmware}` : ''}
                    </span>
                    <code className="scan-host">{console.host}</code>
                    <span className="scan-action">Connect</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : !scanError ? (
            <p className="scan-empty">
              No consoles answered. Check that the desk is on the same network
              and reachable on UDP 10023.
            </p>
          ) : null}
        </section>
      ) : null}

      {sceneChoices ? (
        <section className="scene-picker">
          <div>
            <strong>{sceneChoices.length} scenes in this backup</strong>
            <span>Choose the scene to open. Nothing is written to a console.</span>
          </div>
          <select
            className="scene-select"
            value={selectedScene}
            onChange={(event) => setSelectedScene(event.target.value)}
            aria-label="Scene to import"
          >
            {sceneChoices.map((scene) => (
              <option value={scene} key={scene}>
                {scene}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="primary-button"
            disabled={importing || !selectedScene}
            onClick={() => {
              if (pendingFile.current) {
                void importFile(pendingFile.current, selectedScene)
              }
            }}
          >
            Load scene
          </button>
          <button type="button" className="ghost-button" onClick={cancelImport}>
            Cancel
          </button>
        </section>
      ) : null}

      {status.via === 'proxy' &&
      proxyStatus &&
      !proxyStatus.reachable ? (
        <div className="error-banner" role="alert">
          <strong>Proxy:</strong> link lost. The flow view will resume
          when Proxy is back; meters and live changes are paused.
        </div>
      ) : null}

      {error || importError ? (
        <div className="error-banner" role="alert">
          <strong>Bridge:</strong> {importError ?? error}
        </div>
      ) : null}

      {view === 'io' ? (
        <IoConfigPage
          config={ioConfig}
          onChange={setIoConfig}
          graph={namedGraph}
        />
      ) : (
        <main className={`workspace ${zen ? 'is-zen' : ''}`}>
          {namedGraph ? (
            <FilterPanel
              graph={namedGraph}
              sections={sections}
              kinds={kinds}
              onToggleSection={toggleSection}
              onToggleKind={toggleKind}
              showValues={showValues}
              onToggleValues={() => setShowValues((value) => !value)}
              showSilent={showSilent}
              onToggleSilent={() => setShowSilent((value) => !value)}
              showMuted={showMuted}
              onToggleMuted={() => setShowMuted((value) => !value)}
              showMeters={showMeters}
              isLive={status.mode === 'live' && status.state === 'ready'}
              onToggleMeters={() => {
                autoMeters.current = false
                setShowMeters((value) => !value)
              }}
              mainView={namedGraph.mainView}
              onMainView={(mode) => send({ type: 'mainView', mode })}
              dcaLayer={dcaLayer}
              onToggleDcaLayer={() => {
                setDcaLayer((value) => !value)
                setActiveDcaId(null)
              }}
              activeDca={activeDca}
              onSelectDca={setActiveDcaId}
              spread={spread}
              onSpread={setSpread}
              onReset={resetFilters}
            />
          ) : null}

          <section
            className={`canvas-panel ${namedGraph ? '' : 'is-empty'}`}
            aria-label="Signal flow canvas"
          >
            <div className="canvas-toolbar">
              {namedGraph ? (
                <>
                  <div className="breadcrumb">
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setFocusId(null)
                        setChainId(null)
                      }}
                    >
                      All systems
                    </button>
                    {chainNode ? (
                      <>
                        <span className="crumbs-sep">›</span>
                        <span className="chain-crumb">
                          Chain: {chainNode.label}
                        </span>
                        <button
                          type="button"
                          className="canvas-expand"
                          onClick={() => setChainId(null)}
                        >
                          Clear
                        </button>
                      </>
                    ) : focusNode ? (
                      <>
                        <span className="crumbs-sep">›</span>
                        <span>{focusNode.label}</span>
                      </>
                    ) : null}
                  </div>
                  <div className="canvas-actions">
                    <span className="canvas-count">
                      {visible.nodes.length} nodes · {visible.edges.length} flows
                    </span>
                    <button
                      type="button"
                      className="canvas-expand"
                      aria-pressed={activeFilter}
                      disabled={!live}
                      title={
                        live
                          ? 'Hide objects and flows without sound in the selected window'
                          : 'Active flows requires a live console'
                      }
                      onClick={() => setActiveFlows((value) => !value)}
                    >
                      Active flows
                    </button>
                    {activeFilter ? (
                      <label className="activity-window">
                        <span>quiet after</span>
                        <select
                          value={activeWindow}
                          onChange={(event) =>
                            setActiveWindow(Number(event.target.value))
                          }
                          aria-label="Active flow timeout"
                        >
                          {[5, 10, 15, 30, 60, 120].map((seconds) => (
                            <option value={seconds} key={seconds}>
                              {seconds} s
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    <button
                      type="button"
                      className="canvas-expand"
                      aria-pressed={
                        activeChainId !== null &&
                        activeChainId === activeSelectedId
                      }
                      disabled={!activeSelectedId}
                      title="Keep only the full input → output chain through the selected object"
                      onClick={() => {
                        if (!activeSelectedId) return
                        if (activeChainId === activeSelectedId) {
                          setChainId(null)
                          return
                        }
                        setChainId(activeSelectedId)
                        setFocusId(null)
                      }}
                    >
                      Filter chain
                    </button>
                    <button
                      type="button"
                      className="canvas-expand"
                      aria-pressed={
                        activeFocusId !== null &&
                        activeFocusId === activeSelectedId
                      }
                      disabled={!activeSelectedId}
                      title="Zoom to the selected object and its direct neighbours"
                      onClick={() => {
                        if (!activeSelectedId) return
                        if (activeFocusId === activeSelectedId) {
                          setFocusId(null)
                          return
                        }
                        setFocusId(activeSelectedId)
                        setChainId(null)
                      }}
                    >
                      Zoom
                    </button>
                    <button
                      type="button"
                      className="canvas-expand"
                      aria-pressed={zen}
                      onClick={() => setZen((value) => !value)}
                    >
                      {zen ? 'Collapse' : 'Expand'}
                    </button>
                    <button
                      type="button"
                      className="canvas-expand"
                      aria-pressed={maximized}
                      title={
                        maximized
                          ? 'Restore the Flows header and side panels'
                          : 'Fill the window with the flow canvas'
                      }
                      onClick={() => setMaximized((value) => !value)}
                    >
                      {maximized ? 'Restore' : 'Maximise'}
                    </button>
                  </div>
                </>
              ) : (
                <span className="canvas-count">No console loaded</span>
              )}
            </div>

            {namedGraph ? (
              <FlowGraphView
                ref={graphRef}
                graph={namedGraph}
                nodes={visible.nodes}
                edges={visible.edges}
                selectedId={activeSelectedId}
                highlightId={selectedId ? activeSelectedId : null}
                onSelect={selectNode}
                onClearSelection={clearSelection}
                onFocus={(id) => {
                  setFocusId(id)
                  setChainId(null)
                  selectNode(id)
                }}
                showValues={showValues}
                showMeters={showMeters}
                dcaLayer={dcaLayer}
                activeDca={activeDca}
                spread={spread}
                emptyHint={
                  activeFilter
                    ? `No sound detected in the last ${activeWindow} s`
                    : undefined
                }
              />
            ) : status.state === 'connecting' || status.state === 'downloading' ? (
              <div className="canvas-placeholder">
                <div className="spinner" aria-hidden="true" />
                <strong>
                  {status.state === 'connecting' ? 'Connecting…' : 'Reading…'}
                </strong>
                <p>{status.message}</p>
              </div>
            ) : (
              <div className="canvas-placeholder welcome">
                <div className="welcome-card">
                  <span className="welcome-mark" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <strong>No console loaded</strong>
                  <p>
                    Run Demo, scan the network, or connect to a known desk.
                  </p>
                  <div className="welcome-actions">
                    {switchReady ? (
                      <button
                        type="button"
                        className="primary-button switch-glow"
                        onClick={connectViaSwitch}
                      >
                        Connect via Proxy
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={
                        switchReady ? 'ghost-button' : 'primary-button'
                      }
                      onClick={loadDemo}
                    >
                      Run Demo
                    </button>
                    {selectedVia === 'direct' ? (
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => void scanNetwork()}
                        disabled={scanning}
                      >
                        {scanning ? 'Scanning…' : 'Scan network'}
                      </button>
                    ) : null}
                  </div>
                  <span className="welcome-hint">
                    {error
                      ? 'The bridge is not reachable. Start it with npm run dev.'
                      : switchReady
                        ? 'Proxy is ready — one shared desk connection for Flows and Mixer.'
                        : 'Enter a desk IP above and press Connect, or open a scene file.'}
                  </span>
                </div>
              </div>
            )}
          </section>

          {namedGraph ? (
            <DetailsPanel
              graph={namedGraph}
              node={selectedNode}
              focusId={activeFocusId}
              chainId={activeChainId}
              onSelect={selectNode}
              onFocus={(id) => {
                setFocusId(id)
                if (id) {
                  setChainId(null)
                  selectNode(id)
                }
              }}
              onChain={(id) => {
                setChainId(id)
                if (id) {
                  setFocusId(null)
                  selectNode(id)
                }
              }}
            />
          ) : null}
        </main>
      )}

      <footer className="footer">
        <span>
          Read-only snapshot ·{' '}
          {namedGraph?.source === 'file'
            ? 'scene file'
            : namedGraph
              ? status.via === 'proxy'
                ? 'via Proxy'
                : 'OSC over UDP 10023'
              : 'no console'}{' '}
          ·{' '}
          {showSilent
            ? 'silent routes at -∞ shown'
            : 'silent routes at -∞ hidden'}{' '}
          · {showMuted ? 'muted routes shown' : 'muted routes hidden'}
        </span>
        {namedGraph ? (
          <span className="mono">
            fetched {new Date(namedGraph.generatedAt).toLocaleTimeString()}
          </span>
        ) : null}
      </footer>
    </div>
  )
}

export default App
