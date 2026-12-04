import type {
  EdgeKind,
  FlowGraph,
  MainView,
  MainViewMode,
  Section,
} from '../../../../packages/core/types.ts'
import {
  withoutMutedRoutes,
  withoutSilentRoutes,
} from '../../../../packages/core/graph.ts'
import { formatDb, levelToDb } from '../../../../packages/core/level.ts'
import {
  EDGE_KINDS,
  EDGE_LABELS,
  SECTION_COLORS,
  SECTION_LABELS,
  SECTIONS,
} from '../lib/layout.ts'
import { countByKind, countBySection } from '../lib/filters.ts'

interface FilterPanelProps {
  graph: FlowGraph
  sections: Section[]
  kinds: EdgeKind[]
  onToggleSection: (section: Section) => void
  onToggleKind: (kind: EdgeKind) => void
  showValues: boolean
  onToggleValues: () => void
  showSilent: boolean
  onToggleSilent: () => void
  showMeters: boolean
  isLive: boolean
  onToggleMeters: () => void
  mainView: MainView
  onMainView: (mode: MainViewMode) => void
  showMuted: boolean
  onToggleMuted: () => void
  dcaLayer: boolean
  onToggleDcaLayer: () => void
  activeDca: number | null
  onSelectDca: (id: number | null) => void
  spread: number
  onSpread: (value: number) => void
  onReset: () => void
}

export function FilterPanel({
  graph,
  sections,
  kinds,
  onToggleSection,
  onToggleKind,
  showValues,
  onToggleValues,
  showSilent,
  onToggleSilent,
  showMeters,
  isLive,
  onToggleMeters,
  mainView,
  onMainView,
  showMuted,
  onToggleMuted,
  dcaLayer,
  onToggleDcaLayer,
  activeDca,
  onSelectDca,
  spread,
  onSpread,
  onReset,
}: FilterPanelProps) {
  const countedGraph = (() => {
    let counted = showSilent ? graph : withoutSilentRoutes(graph)
    if (!showMuted) counted = withoutMutedRoutes(counted)
    return counted
  })()
  const sectionCounts = countBySection(countedGraph)
  const kindCounts = countByKind(countedGraph)

  return (
    <aside className="side-panel filter-panel" aria-label="Graph filters">
      <div className="panel-heading">
        <span className="eyebrow">Filters</span>
        <button type="button" className="ghost-button" onClick={onReset}>
          Reset
        </button>
      </div>

      <section className="filter-group">
        <h3 className="filter-title">Sections</h3>
        <ul className="toggle-list">
          {SECTIONS.map((section) => {
            const active = sections.includes(section)
            return (
              <li key={section}>
                <button
                  type="button"
                  className={`toggle-row ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onToggleSection(section)}
                >
                  <span
                    className="swatch"
                    style={{ background: SECTION_COLORS[section] }}
                    aria-hidden="true"
                  />
                  <span className="toggle-label">{SECTION_LABELS[section]}</span>
                  <span className="toggle-count">{sectionCounts[section]}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>

      <section className="filter-group">
        <h3 className="filter-title">Flow types</h3>
        <ul className="toggle-list">
          {EDGE_KINDS.map((kind) => {
            const active = kinds.includes(kind)
            return (
              <li key={kind}>
                <button
                  type="button"
                  className={`toggle-row ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onToggleKind(kind)}
                >
                  <span className={`line-swatch kind-${kind}`} aria-hidden="true" />
                  <span className="toggle-label">{EDGE_LABELS[kind]}</span>
                  <span className="toggle-count">{kindCounts[kind]}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>

      <section className="filter-group">
        <h3 className="filter-title">Layout</h3>
        <label className="range-field">
          <span className="field-label">Horizontal spread</span>
          <div className="range-row">
            <input
              type="range"
              min={1}
              max={2.5}
              step={0.05}
              value={spread}
              onChange={(event) => onSpread(Number(event.target.value))}
              aria-label="Horizontal spacing between signal-flow columns"
            />
            <output>{spread.toFixed(2)}×</output>
          </div>
          <small>
            Add room between columns when routes overlap. The graph re-fits
            automatically.
          </small>
        </label>
      </section>

      <section className="filter-group">
        <h3 className="filter-title">Layers</h3>
        <label className="main-view">
          <span className="field-label">Main output</span>
          <select
            value={mainView.mode}
            onChange={(event) =>
              onMainView(event.target.value as MainViewMode)
            }
          >
            <option value="auto">Auto — desk {mainView.deskMode}</option>
            <option value="lcr">L / C / R</option>
            <option value="lrm">L/R + Mono</option>
          </select>
          <small>
            {mainView.lcr
              ? 'LCR pan: left → centre → right'
              : 'Stereo L/R plus independent M/C'}
          </small>
        </label>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={showValues}
            onChange={onToggleValues}
          />
          <span>
            <strong>Show values</strong>
            <small>Levels on flows and nodes</small>
          </span>
        </label>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={showMeters}
            onChange={onToggleMeters}
            disabled={!isLive}
          />
          <span>
            <strong>Live meters</strong>
            <small>{isLive ? 'Colour flows by level' : 'Live console only'}</small>
          </span>
        </label>
        {showMeters && isLive ? (
          <div className="meter-legend" aria-hidden="true">
            <span>-54</span>
            <i />
            <span>0 dB</span>
          </div>
        ) : null}
        <label className="switch-row">
          <input
            type="checkbox"
            checked={showSilent}
            onChange={onToggleSilent}
          />
          <span>
            <strong>Show silent routes</strong>
            <small>Include levels at -∞</small>
          </span>
        </label>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={showMuted}
            onChange={onToggleMuted}
          />
          <span>
            <strong>Show muted routes</strong>
            <small>Include routes from muted strips</small>
          </span>
        </label>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={dcaLayer}
            onChange={onToggleDcaLayer}
          />
          <span>
            <strong>DCA affects</strong>
            <small>Levels, not routing</small>
          </span>
        </label>
      </section>

      {dcaLayer ? (
        <section className="filter-group dca-group">
          <div className="dca-heading">
            <h3 className="filter-title">DCA groups</h3>
            {activeDca ? (
              <button
                type="button"
                className="link-button"
                onClick={() => onSelectDca(null)}
              >
                Clear
              </button>
            ) : null}
          </div>

          {graph.dcas.length === 0 ? (
            <p className="muted-note">
              No DCA assignments were found on the console.
            </p>
          ) : (
            <ul className="dca-list">
              {graph.dcas.map((dca) => (
                <li key={dca.id}>
                  <button
                    type="button"
                    className={`dca-row ${activeDca === dca.id ? 'is-active' : ''}`}
                    onClick={() =>
                      onSelectDca(activeDca === dca.id ? null : dca.id)
                    }
                  >
                    <span
                      className="swatch"
                      style={{ background: dca.color }}
                      aria-hidden="true"
                    />
                    <span className="dca-name">
                      <strong>{dca.name}</strong>
                      <small>{dca.members.length} members</small>
                    </span>
                    <span className="dca-level">
                      {dca.on ? `${formatDb(levelToDb(dca.fader))} dB` : 'OFF'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="muted-note">
            Selecting a DCA dims every strip it does not control. DCA gain is not
            baked into the flow values.
          </p>
        </section>
      ) : null}
    </aside>
  )
}
