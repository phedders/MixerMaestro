import { useEffect, useState } from 'react'
import type { ParamArg, Role } from '../../../../packages/core/xremote.ts'
import { formatDb, levelToDb } from '../../../../packages/core/level.ts'
import { OSC } from '../api.ts'
import { FlowsButton } from '../flows/FlowsContext.tsx'
import { ChannelConfig } from './ChannelConfig.tsx'
import {
  auxBase,
  boolAt,
  busBase,
  busName,
  channelBase,
  dcaName,
  matrixName,
  numberAt,
  pad2,
  sourceLabel,
  stringAt,
  STRIP_COLORS,
  type ParamMap,
} from '../params.ts'

export type DetailKind = 'channel' | 'bus' | 'aux'

interface DetailPanelProps {
  kind: DetailKind
  id: number
  params: ParamMap
  role: Role
  canMix: boolean
  ready: boolean
  docked: boolean
  onToggleDock(): void
  onOpenEditor(panel: 'eq' | 'gate' | 'comp'): void
  onClose(): void
  send(address: string, args: ParamArg[], immediate?: boolean): void
}

export function DetailPanel({
  kind,
  id,
  params,
  role,
  canMix,
  ready,
  docked,
  onToggleDock,
  onOpenEditor,
  onClose,
  send,
}: DetailPanelProps) {
  const base =
    kind === 'channel'
      ? channelBase(id)
      : kind === 'bus'
        ? busBase(id)
        : auxBase(id)
  const canAdmin = role === 'admin'
  const writable = canMix && ready
  const adminWritable = canAdmin && ready
  const nameAddress = `${base}/config/name`
  const fallback =
    kind === 'channel'
      ? `Ch ${pad2(id)}`
      : kind === 'bus'
        ? `Bus ${pad2(id)}`
        : `Aux ${pad2(id)}`
  const name = stringAt(params, nameAddress, fallback)
  const fader = numberAt(params, `${base}/mix/fader`, 0.75)
  const on = boolAt(params, `${base}/mix/on`, true)
  const panRaw = numberAt(params, `${base}/mix/pan`, 0.5)
  const pan = Math.round(
    Math.max(-100, Math.min(100, (panRaw * 2 - 1) * 100)),
  )
  const colorIndex = numberAt(params, `${base}/config/color`, 0)
  const [nameDraft, setNameDraft] = useState(name)
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    setNameDraft(name)
    // Only reset when a different strip is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, id])

  useEffect(() => {
    if (!focused) setNameDraft(name)
  }, [name, focused])

  const commitName = () => {
    if (!adminWritable) return
    const value = nameDraft.trim()
    if (value !== name) send(nameAddress, [OSC.s(value)], true)
  }

  const setFader = (value: number) =>
    send(`${base}/mix/fader`, [OSC.f(value)])
  const toggleMute = () => send(`${base}/mix/on`, [OSC.i(on ? 0 : 1)], true)
  const setPan = (value: number) =>
    send(`${base}/mix/pan`, [OSC.f((value + 100) / 200)])

  const sendTargets =
    kind === 'bus'
      ? Array.from({ length: 6 }, (_, index) => ({
          id: index + 1,
          name: matrixName(params, index + 1),
        }))
      : Array.from({ length: 16 }, (_, index) => ({
          id: index + 1,
          name: busName(params, index + 1),
        }))

  const dcaMask = numberAt(params, `${channelBase(id)}/grp/dca`, 0)

  return (
    <aside
      className={`detail${docked ? ' is-docked' : ''}`}
      aria-label={`${fallback} details`}
    >
      <div className="detail-head">
        <div>
          <p className="eyebrow">
            {kind === 'channel'
              ? 'Channel'
              : kind === 'bus'
                ? 'Mix bus'
                : 'Aux input'}{' '}
            {pad2(id)}
          </p>
          <h2>{name || fallback}</h2>
        </div>
        <div className="detail-head-tools">
          <button
            type="button"
            className="ghost detail-dock"
            onClick={onToggleDock}
            title={docked ? 'Float panel over the mixer' : 'Dock panel into the page'}
          >
            {docked ? 'Float' : 'Dock'}
          </button>
          {kind !== 'aux' ? (
            <FlowsButton
              nodeId={kind === 'channel' ? `ch:${id}` : `bus:${id}`}
              label={name || fallback}
            />
          ) : null}
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close details">
            ×
          </button>
        </div>
      </div>

      <div className="detail-scroll">
        <section className="detail-section">
          <div className="field">
            <label htmlFor="detail-name">Name</label>
            <input
              id="detail-name"
              value={nameDraft}
              maxLength={12}
              disabled={!adminWritable}
              onChange={(event) => setNameDraft(event.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false)
                commitName()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur()
                }
              }}
            />
            {!canAdmin ? <span className="hint">Admin only</span> : null}
          </div>

          <div className="field">
            <label>Colour</label>
            <div className="swatches">
              {STRIP_COLORS.map((color, index) => (
                <button
                  key={color}
                  type="button"
                  className={`swatch${index === colorIndex ? ' is-active' : ''}`}
                  style={{ background: color }}
                  disabled={!adminWritable}
                  aria-label={`Colour ${index}`}
                  onClick={() =>
                    send(`${base}/config/color`, [OSC.i(index)], true)
                  }
                />
              ))}
            </div>
          </div>

          {kind === 'channel' ? (
            <div className="detail-meta">
              <span>Source</span>
              <strong>
                {sourceLabel(numberAt(params, `${base}/config/source`, 0))}
              </strong>
            </div>
          ) : kind === 'aux' ? (
            <div className="detail-meta">
              <span>Input</span>
              <strong>Aux {pad2(id)}</strong>
            </div>
          ) : null}
        </section>

        <section className="detail-section">
          <div className="fader-row">
            <div>
              <p className="eyebrow">Fader</p>
              <strong className="big-value">{formatDb(levelToDb(fader))} dB</strong>
            </div>
            <button
              type="button"
              className={`mute-button${on ? ' is-on' : ''}`}
              disabled={!writable}
              onClick={toggleMute}
            >
              {on ? 'ON' : 'MUTE'}
            </button>
          </div>
          <input
            className="wide-fader"
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={fader}
            disabled={!writable}
            onChange={(event) => setFader(Number(event.target.value))}
          />
          <div className="fader-scale">
            <span>-∞</span>
            <span>-30</span>
            <span>-10</span>
            <span>0</span>
            <span>+10</span>
          </div>

          <div className="field field-inline">
            <label htmlFor="detail-pan">Pan</label>
            <input
              id="detail-pan"
              type="range"
              min={-100}
              max={100}
              step={1}
              value={pan}
              disabled={!writable}
              onChange={(event) => setPan(Number(event.target.value))}
            />
            <span className="mono-value">
              {pan === 0 ? 'C' : pan < 0 ? `L${Math.abs(pan)}` : `R${pan}`}
            </span>
          </div>

          {kind !== 'bus' ? (
            <div className="toggle-row">
              <button
                type="button"
                className={`chip${boolAt(params, `${base}/mix/st`, false) ? ' is-on' : ''}`}
                disabled={!writable}
                onClick={() =>
                  send(
                    `${base}/mix/st`,
                    [OSC.i(boolAt(params, `${base}/mix/st`) ? 0 : 1)],
                    true,
                  )
                }
              >
                Main L/R
              </button>
              <button
                type="button"
                className={`chip${boolAt(params, `${base}/mix/mono`, false) ? ' is-on' : ''}`}
                disabled={!writable}
                onClick={() =>
                  send(
                    `${base}/mix/mono`,
                    [OSC.i(boolAt(params, `${base}/mix/mono`) ? 0 : 1)],
                    true,
                  )
                }
              >
                Mono
              </button>
            </div>
          ) : null}
        </section>

        <ChannelConfig
          kind={kind}
          id={id}
          base={base}
          params={params}
          canMix={canMix}
          ready={ready}
          onOpenEditor={onOpenEditor}
          send={send}
        />

        <section className="detail-section">
          <p className="eyebrow">
            {kind === 'bus' ? 'Matrix sends' : 'Bus sends'}
          </p>
          <div className="send-list">
            {sendTargets.map((target) => {
              const levelAddress = `${base}/mix/${pad2(target.id)}/level`
              const onAddress = `${base}/mix/${pad2(target.id)}/on`
              const level = numberAt(params, levelAddress, 0)
              const targetOn = boolAt(params, onAddress, false)
              return (
                <div className="send-row" key={target.id}>
                  <button
                    type="button"
                    className={`send-on${targetOn ? ' is-on' : ''}`}
                    disabled={!writable}
                    onClick={() =>
                      send(onAddress, [OSC.i(targetOn ? 0 : 1)], true)
                    }
                    title={targetOn ? 'Turn send off' : 'Turn send on'}
                  >
                    {targetOn ? 'ON' : 'OFF'}
                  </button>
                  <span className="send-name">{target.name}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.001}
                    value={level}
                    disabled={!writable}
                    onChange={(event) =>
                      send(levelAddress, [OSC.f(Number(event.target.value))])
                    }
                  />
                  <span className="send-level">{formatDb(levelToDb(level))}</span>
                </div>
              )
            })}
          </div>
        </section>

        {kind === 'channel' ? (
          <section className="detail-section">
            <p className="eyebrow">DCA membership</p>
            <div className="dca-grid">
              {Array.from({ length: 8 }, (_, index) => {
                const bit = 1 << index
                const member = (dcaMask & bit) !== 0
                return (
                  <label
                    key={index}
                    className={`dca-check${member ? ' is-on' : ''}`}
                    title={dcaName(params, index + 1)}
                  >
                    <input
                      type="checkbox"
                      checked={member}
                      disabled={!writable}
                      onChange={() =>
                        send(
                          `${base}/grp/dca`,
                          [OSC.i(member ? dcaMask & ~bit : dcaMask | bit)],
                          true,
                        )
                      }
                    />
                    <span>{index + 1}</span>
                  </label>
                )
              })}
            </div>
          </section>
        ) : null}

      </div>
    </aside>
  )
}
