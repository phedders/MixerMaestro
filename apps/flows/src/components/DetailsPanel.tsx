import type { FlowEdge, FlowGraph, FlowNode } from '../../../../packages/core/types.ts'
import { formatDb, levelToDb } from '../../../../packages/core/level.ts'
import { SECTION_LABELS } from '../lib/layout.ts'

interface DetailsPanelProps {
  graph: FlowGraph
  node: FlowNode | null
  focusId: string | null
  chainId: string | null
  onSelect: (id: string) => void
  onFocus: (id: string | null) => void
  onChain: (id: string | null) => void
}

function edgeName(edge: FlowEdge): string {
  if (edge.kind === 'insert') return 'insert'
  return `${formatDb(edge.db)} dB`
}

export function DetailsPanel({
  graph,
  node,
  focusId,
  chainId,
  onSelect,
  onFocus,
  onChain,
}: DetailsPanelProps) {
  const incoming = node
    ? graph.edges.filter((edge) => edge.to === node.id)
    : []
  const outgoing = node
    ? graph.edges.filter((edge) => edge.from === node.id)
    : []
  const nodeById = new Map(graph.nodes.map((item) => [item.id, item]))

  return (
    <aside className="side-panel details-panel" aria-label="Console and node details">
      <section className="console-card">
        <div className="panel-heading">
          <span className="eyebrow">Console</span>
          <span className={`source-pill ${graph.source}`}>{graph.source}</span>
        </div>
        <h2 className="console-name">{graph.console.name}</h2>
        <p className="console-model">
          {graph.console.model}
          {graph.console.firmware
            ? graph.source === 'file'
              ? ` · scene v${graph.console.firmware}`
              : ` · fw ${graph.console.firmware}`
            : ''}
        </p>

        <dl className="meta-grid">
          <div>
            <dt>Source</dt>
            <dd>
              {graph.source === 'file'
                ? 'local file'
                : (graph.console.host ?? 'demo')}
            </dd>
          </div>
          <div>
            <dt>Link</dt>
            <dd>
              {graph.console.via === 'proxy'
                ? 'Proxy'
                : graph.source === 'file'
                  ? '—'
                  : `UDP ${graph.console.port}`}
            </dd>
          </div>
          <div>
            <dt>Mono</dt>
            <dd>{graph.console.monoMode ?? '—'}</dd>
          </div>
          <div>
            <dt>Routing</dt>
            <dd>{graph.console.routingMode ?? '—'}</dd>
          </div>
        </dl>

        {graph.console.globals && graph.console.globals.length > 0 ? (
          <div className="global-routing">
            <span className="field-label">Input routing</span>
            {graph.console.globals.map((item) => (
              <div className="global-row" key={item.label}>
                <span>{item.label}</span>
                <code>{item.value}</code>
              </div>
            ))}
          </div>
        ) : null}

        {graph.console.aes50 && graph.console.aes50.length > 0 ? (
          <div className="global-routing">
            <span className="field-label">AES50 devices</span>
            {graph.console.aes50.map((port) => (
              <div className="global-row" key={port.port}>
                <span>AES50 {port.port}</span>
                <code>
                  {port.devices
                    .map(
                      (device) =>
                        `${device.name} ${device.start}–${device.end}`,
                    )
                    .join(' · ')}
                </code>
              </div>
            ))}
          </div>
        ) : null}

        {graph.fxRack.length > 0 ? (
          <div className="fx-rack">
            <span className="field-label">FX rack</span>
            {graph.fxRack.map((fx) => (
              <div className="fx-row" key={fx.id}>
                <span>FX {fx.id}</span>
                <span className="fx-type">{fx.type}</span>
                <code>{fx.insertAt ?? 'unrouted'}</code>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="inspector-card">
        <div className="panel-heading">
          <span className="eyebrow">Inspector</span>
          {focusId ? (
            <button
              type="button"
              className="link-button"
              onClick={() => onFocus(null)}
            >
              All systems
            </button>
          ) : null}
        </div>

        {node ? (
          <>
            <div className="node-title">
              <div>
                <h3>{node.label}</h3>
                <p>{node.sublabel}</p>
              </div>
              <span className="section-tag">{SECTION_LABELS[node.section]}</span>
            </div>

            <div className="readout-row">
              <div>
                <span className="field-label">Level</span>
                <strong>{node.db === null ? 'Route' : `${formatDb(node.db)} dB`}</strong>
              </div>
              <div>
                <span className="field-label">State</span>
                <strong className={node.muted ? 'muted' : 'live'}>
                  {node.muted ? 'Muted' : 'Live'}
                </strong>
              </div>
            </div>

            {node.dcas.length > 0 ? (
              <div className="dca-affects">
                <span className="field-label">DCA affects</span>
                {node.dcas.map((id) => {
                  const dca = graph.dcas.find((item) => item.id === id)
                  if (!dca) return null
                  return (
                    <div className="dca-affect-row" key={id}>
                      <span
                        className="swatch"
                        style={{ background: dca.color }}
                        aria-hidden="true"
                      />
                      <span>{dca.name}</span>
                      <code>{dca.on ? `${formatDb(levelToDb(dca.fader))} dB` : 'OFF'}</code>
                    </div>
                  )
                })}
                <p className="muted-note">
                  DCA level is applied on top of the strip fader at run time.
                </p>
              </div>
            ) : null}

            {node.badges.length > 0 ? (
              <div className="badge-row">
                {node.badges.map((badge) => (
                  <span className="node-badge" key={badge}>
                    {badge}
                  </span>
                ))}
              </div>
            ) : null}

            <div className="inspector-actions">
              <button
                type="button"
                className="ghost-button"
                title="Show only the input → output chain through this object"
                onClick={() => onChain(chainId === node.id ? null : node.id)}
              >
                {chainId === node.id ? 'Clear chain filter' : 'Filter chain'}
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => onFocus(focusId === node.id ? null : node.id)}
              >
                {focusId === node.id ? 'Leave system focus' : 'Zoom in'}
              </button>
            </div>

            {node.address ? (
              <div className="address-row">
                <span className="field-label">OSC</span>
                <code>{node.address}</code>
              </div>
            ) : null}

            <div className="connection-block">
              <span className="field-label">Incoming</span>
              {incoming.length === 0 ? (
                <p className="muted-note">No upstream routes.</p>
              ) : (
                <ul className="connection-list">
                  {incoming.map((edge) => {
                    const other = nodeById.get(edge.from)
                    return (
                      <li key={edge.id}>
                        <button
                          type="button"
                          onClick={() => onSelect(edge.from)}
                        >
                          <span>{other?.label ?? edge.from}</span>
                          <span className="connection-value">
                            {edgeName(edge)}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="connection-block">
              <span className="field-label">Outgoing</span>
              {outgoing.length === 0 ? (
                <p className="muted-note">No downstream routes.</p>
              ) : (
                <ul className="connection-list">
                  {outgoing.map((edge) => {
                    const other = nodeById.get(edge.to)
                    return (
                      <li key={edge.id}>
                        <button
                          type="button"
                          onClick={() => onSelect(edge.to)}
                        >
                          <span>{other?.label ?? edge.to}</span>
                          <span className="connection-value">
                            {edgeName(edge)}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="inspector-actions">
              <button
                type="button"
                className="ghost-button"
                title="Show only the input → output chain through this object"
                onClick={() => onChain(chainId === node.id ? null : node.id)}
              >
                {chainId === node.id ? 'Clear chain filter' : 'Filter chain'}
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => onFocus(focusId === node.id ? null : node.id)}
              >
                {focusId === node.id ? 'Leave system focus' : 'Zoom in'}
              </button>
            </div>
          </>
        ) : (
          <p className="muted-note">
            Select a node in the flow to inspect its level, DCA groups and OSC
            address.
          </p>
        )}
      </section>

      {graph.warnings.length > 0 ? (
        <section className="warning-card">
          <span className="field-label">Warnings</span>
          {graph.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </section>
      ) : null}
    </aside>
  )
}
