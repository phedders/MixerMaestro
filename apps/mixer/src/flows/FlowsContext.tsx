import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

interface FlowsTarget {
  nodeId: string
  label: string
}

interface FlowsContextValue {
  open(nodeId: string, label?: string): void
}

const FlowsContext = createContext<FlowsContextValue | null>(null)

/**
 * The Mixer opens a small embedded Flows view for strips, buses, matrices,
 * mains, FX slots and outputs. Flows itself supports `?focus=` (direct
 * neighbours) and `?chain=` (the full upstream/downstream path).
 */
export function FlowsProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<FlowsTarget | null>(null)
  const [mode, setMode] = useState<'focus' | 'chain'>('focus')
  const [expanded, setExpanded] = useState(false)
  const [iframeMaximized, setIframeMaximized] = useState(false)

  const open = useCallback((nodeId: string, label?: string) => {
    setTarget({ nodeId, label: label || nodeId })
    setMode('focus')
  }, [])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const data = event.data as
        | { type?: string; maximized?: boolean }
        | null
      if (data?.type !== 'mixer-maestro:flows-chrome') return
      setIframeMaximized(data.maximized === true)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (iframeMaximized || expanded) {
        setIframeMaximized(false)
        setExpanded(false)
        return
      }
      setTarget(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target, iframeMaximized, expanded])

  const value = useMemo(() => ({ open }), [open])
  const base = import.meta.env.DEV ? '/' : '/flows/'
  const embedUrl = target
    ? `${base}?${new URLSearchParams({ embed: '1', [mode]: target.nodeId })}`
    : ''
  const fullUrl = target
    ? `${base}?${new URLSearchParams({ [mode]: target.nodeId })}`
    : base

  return (
    <FlowsContext.Provider value={value}>
      {children}
      {target ? (
        <div
          className={`flows-modal${
            expanded || iframeMaximized ? ' is-maximized' : ''
          }`}
          role="dialog"
          aria-modal="true"
          aria-label={`${target.label} in Flows`}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setTarget(null)
          }}
        >
          <div
            className={`flows-modal-panel${
              expanded || iframeMaximized ? ' is-maximized' : ''
            }${iframeMaximized ? ' is-iframe-maximized' : ''}`}
          >
            <div className="flows-modal-head">
              <div>
                <p className="eyebrow">Signal flow</p>
                <h2>{target.label}</h2>
              </div>
              <div className="flows-modal-tools">
                <div className="flows-mode">
                  <button
                    type="button"
                    className={mode === 'focus' ? 'is-active' : ''}
                    onClick={() => setMode('focus')}
                    title="Show the object and its direct neighbours"
                  >
                    Around
                  </button>
                  <button
                    type="button"
                    className={mode === 'chain' ? 'is-active' : ''}
                    onClick={() => setMode('chain')}
                    title="Show the full upstream and downstream path"
                  >
                    Full chain
                  </button>
                </div>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setExpanded((value) => !value)}
                  title={
                    expanded
                      ? 'Restore the flow window'
                      : 'Fill the browser window with Flows'
                  }
                >
                  {expanded ? 'Restore' : 'Maximise'}
                </button>
                <a className="ghost" href={fullUrl} target="_blank" rel="noreferrer">
                  Open full ↗
                </a>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setTarget(null)}
                  aria-label="Close flow view"
                >
                  ×
                </button>
              </div>
            </div>
            <iframe
              key={embedUrl}
              className="flows-modal-frame"
              src={embedUrl}
              title={`Flows around ${target.label}`}
              allow="fullscreen"
            />
          </div>
        </div>
      ) : null}
    </FlowsContext.Provider>
  )
}

export function useFlows(): FlowsContextValue {
  const context = useContext(FlowsContext)
  if (!context) throw new Error('FlowsProvider is missing')
  return context
}

export function FlowsButton({
  nodeId,
  label,
  className = '',
  title,
}: {
  nodeId: string
  label?: string
  className?: string
  title?: string
}) {
  const { open } = useFlows()
  return (
    <button
      type="button"
      className={`flows-link ${className}`.trim()}
      title={title ?? `Show ${label ?? 'this object'} in Flows`}
      aria-label={title ?? `Show ${label ?? 'this object'} in Flows`}
      onClick={(event) => {
        event.stopPropagation()
        open(nodeId, label)
      }}
    >
      <FlowsIcon />
    </button>
  )
}

function FlowsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="5" cy="6" r="2.2" />
      <circle cx="19" cy="6" r="2.2" />
      <circle cx="12" cy="18" r="2.2" />
      <path d="M7 7.4l3.4 8.2M17 7.4l-3.4 8.2M7.2 6h9.6" />
    </svg>
  )
}
