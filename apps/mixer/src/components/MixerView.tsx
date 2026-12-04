import { useEffect, useMemo, useState } from 'react'
import type { ParamArg, Role } from '../../../../packages/core/xremote.ts'
import { OSC } from '../api.ts'
import {
  auxBase,
  auxName,
  boolAt,
  busBase,
  busName,
  channelBase,
  channelName,
  dcaBase,
  dcaName,
  mainName,
  matrixBase,
  matrixName,
  numberAt,
  pad2,
  stringAt,
  type ParamMap,
} from '../params.ts'
import { DetailPanel, type DetailKind } from './DetailPanel.tsx'
import { FlowsButton } from '../flows/FlowsContext.tsx'
import { Meter } from './Meter.tsx'
import { Strip } from './Strip.tsx'
import { ChannelEqModal } from './ChannelEqModal.tsx'
import { resolveSpill, type SpillKind } from '../spill.ts'

type Tab = 'channels' | 'buses' | 'matrices' | 'mains' | 'dca' | 'fx'

interface MixerViewProps {
  params: ParamMap
  meters: Record<number, number[]>
  role: Role
  ready: boolean
  send(address: string, args: ParamArg[], immediate?: boolean): void
}

const TABS: { id: Tab; label: string; count: number }[] = [
  { id: 'channels', label: 'Channels', count: 40 },
  { id: 'buses', label: 'Buses', count: 16 },
  { id: 'matrices', label: 'Matrices', count: 6 },
  { id: 'mains', label: 'Mains', count: 2 },
  { id: 'dca', label: 'DCAs', count: 8 },
  { id: 'fx', label: 'FX', count: 8 },
]

export function MixerView({
  params,
  meters,
  role,
  ready,
  send,
}: MixerViewProps) {
  const [tab, setTab] = useState<Tab>('channels')
  const [selected, setSelected] = useState<{ kind: DetailKind; id: number } | null>(
    null,
  )
  const [spill, setSpill] = useState<{ kind: SpillKind; id: number } | null>(null)
  const [eqOpen, setEqOpen] = useState<{
    kind: 'channel' | 'bus' | 'aux'
    id: number
    panel: 'eq' | 'lowcut' | 'gate' | 'comp'
  } | null>(null)
  const [docked, setDocked] = useState(() => {
    try {
      return window.localStorage.getItem('mixer-detail-docked') === '1'
    } catch {
      return false
    }
  })
  const spillView = useMemo(
    () => (spill ? resolveSpill(spill.kind, spill.id, params) : null),
    [spill, params],
  )
  const canMix = (role === 'operator' || role === 'admin') && ready

  useEffect(() => {
    try {
      window.localStorage.setItem('mixer-detail-docked', docked ? '1' : '0')
    } catch {
      // Storage can be disabled by the browser.
    }
  }, [docked])
  const channelMeters = meters[4] ?? []
  const busMeters = meters[2] ?? []

  const open = (kind: DetailKind, id: number) => setSelected({ kind, id })

  const requestSpill = (kind: SpillKind, id: number) => {
    if (spill?.kind === kind && spill.id === id) {
      setSpill(null)
      return
    }
    setSpill({ kind, id })
    setTab(kind === 'matrix' ? 'buses' : 'channels')
  }

  const spillChannelIds =
    spillView?.tab === 'channels' ? spillView.channelIds : null
  const spillAuxIds =
    spillView?.tab === 'channels' ? spillView.auxIds : null
  const spillBusIds =
    spillView?.tab === 'buses' ? spillView.busIds : null

  const channelList = Array.from({ length: 32 }, (_, index) => index + 1).filter(
    (id) => !spillChannelIds || spillChannelIds.has(id),
  )
  const auxList = Array.from({ length: 8 }, (_, index) => index + 1).filter(
    (id) => !spillAuxIds || spillAuxIds.has(id),
  )
  const busList = Array.from({ length: 16 }, (_, index) => index + 1).filter(
    (id) => !spillBusIds || spillBusIds.has(id),
  )

  return (
    <div className={`mixer-view${selected && docked ? ' has-docked-detail' : ''}`}>
      <div className="mixer-main">
        <div className="section-head">
        <div>
          <h2>Mix surface</h2>
          <p>
            {canMix
              ? 'Faders, mutes and sends go straight to the desk. Names and colours need admin.'
              : 'Live mirror — sign in with an operator or admin token to make changes.'}
          </p>
        </div>
        <div className="legend">
          <span>
            <i className="legend-dot legend-green" /> signal
          </span>
          <span>
            <i className="legend-dot legend-amber" /> hot
          </span>
          <span>
            <i className="legend-dot legend-rose" /> peak
          </span>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Console sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`tab${tab === item.id ? ' is-active' : ''}`}
            onClick={() => {
              setTab(item.id)
              setSpill(null)
            }}
          >
            {item.label}
            <span>{item.count}</span>
          </button>
        ))}
      </div>

      {spillView ? (
        <div className="spill-bar" role="status">
          <div>
            <span className="eyebrow">Spill</span>
            <strong>{spillView.title}</strong>
            <span>{spillView.detail}</span>
          </div>
          <button
            type="button"
            className="ghost"
            onClick={() => setSpill(null)}
          >
            Show all
          </button>
        </div>
      ) : null}

      {tab === 'channels' ? (
        <>
          {channelList.length === 0 ? (
            <p className="spill-empty">No channels routed here.</p>
          ) : (
            <div className="strip-grid">
              {channelList.map((id) => {
                const base = channelBase(id)
                return (
                <Strip
                  key={id}
                  id={id}
                  label={pad2(id)}
                  name={channelName(params, id)}
                  colorIndex={numberAt(params, `${base}/config/color`, 0)}
                  fader={numberAt(params, `${base}/mix/fader`, 0.75)}
                  on={boolAt(params, `${base}/mix/on`, true)}
                  meter={channelMeters[id - 1] ?? 0}
                  disabled={!canMix}
                  onFader={(value) =>
                    send(`${base}/mix/fader`, [OSC.f(value)])
                  }
                  onToggle={() =>
                    send(
                      `${base}/mix/on`,
                      [OSC.i(boolAt(params, `${base}/mix/on`, true) ? 0 : 1)],
                      true,
                    )
                  }
                  onOpen={() => open('channel', id)}
                  onEq={() => setEqOpen({ kind: 'channel', id, panel: 'eq' })}
                  flowsId={`ch:${id}`}
                  flowsLabel={channelName(params, id)}
                />
                )
              })}
            </div>
          )}

          {!spillView || auxList.length > 0 ? (
            <>
              <div className="strip-section-head">
                <h3>AUX inputs</h3>
                <span>
                  {spillView ? `${auxList.length} routed` : '8 channels'}
                </span>
              </div>
              <div className="strip-grid strip-grid-aux">
                {auxList.map((id) => {
                  const base = auxBase(id)
                  return (
                <Strip
                  key={`aux:${id}`}
                  id={id}
                  label={`A${pad2(id)}`}
                  name={auxName(params, id)}
                  colorIndex={numberAt(params, `${base}/config/color`, 0)}
                  fader={numberAt(params, `${base}/mix/fader`, 0.75)}
                  on={boolAt(params, `${base}/mix/on`, true)}
                  meter={0}
                  disabled={!canMix}
                  onFader={(value) =>
                    send(`${base}/mix/fader`, [OSC.f(value)])
                  }
                  onToggle={() =>
                    send(
                      `${base}/mix/on`,
                      [OSC.i(boolAt(params, `${base}/mix/on`, true) ? 0 : 1)],
                      true,
                    )
                  }
                    onOpen={() => open('aux', id)}
                    onEq={() => setEqOpen({ kind: 'aux', id, panel: 'eq' })}
                  />
                  )
                })}
              </div>
            </>
          ) : null}
        </>
      ) : null}

      {tab === 'buses' ? (
        <>
          {busList.length === 0 ? (
            <p className="spill-empty">No buses routed here.</p>
          ) : (
            <div className="strip-grid">
              {busList.map((id) => {
                const base = busBase(id)
                return (
                  <Strip
                    key={id}
                    id={id}
                    label={`B${pad2(id)}`}
                    name={busName(params, id)}
                    colorIndex={numberAt(params, `${base}/config/color`, 0)}
                    fader={numberAt(params, `${base}/mix/fader`, 0.75)}
                    on={boolAt(params, `${base}/mix/on`, true)}
                    meter={busMeters[id - 1] ?? 0}
                    disabled={!canMix}
                    onFader={(value) =>
                      send(`${base}/mix/fader`, [OSC.f(value)])
                    }
                    onToggle={() =>
                      send(
                        `${base}/mix/on`,
                        [OSC.i(boolAt(params, `${base}/mix/on`, true) ? 0 : 1)],
                        true,
                      )
                    }
                    onOpen={() => open('bus', id)}
                    onSpill={() => requestSpill('bus', id)}
                    spillTitle={`Spill channels routed to ${busName(params, id)}`}
                    flowsId={`bus:${id}`}
                    flowsLabel={busName(params, id)}
                  />
                )
              })}
            </div>
          )}
        </>
      ) : null}

      {tab === 'matrices' ? (
        <div className="strip-grid strip-grid-small">
          {Array.from({ length: 6 }, (_, index) => {
            const id = index + 1
            const base = matrixBase(id)
            return (
              <Strip
                key={id}
                id={id}
                label={`M${pad2(id)}`}
                name={matrixName(params, id)}
                colorIndex={numberAt(params, `${base}/config/color`, 0)}
                fader={numberAt(params, `${base}/mix/fader`, 0.75)}
                on={boolAt(params, `${base}/mix/on`, true)}
                meter={busMeters[16 + index] ?? 0}
                disabled={!canMix}
                onFader={(value) =>
                  send(`${base}/mix/fader`, [OSC.f(value)])
                }
                onToggle={() =>
                  send(
                    `${base}/mix/on`,
                    [OSC.i(boolAt(params, `${base}/mix/on`, true) ? 0 : 1)],
                    true,
                  )
                }
                onSpill={() => requestSpill('matrix', id)}
                spillTitle={`Spill buses routed to ${matrixName(params, id)}`}
                flowsId={`mtx:${id}`}
                flowsLabel={matrixName(params, id)}
              />
            )
          })}
        </div>
      ) : null}

      {tab === 'mains' ? (
        <div className="strip-grid strip-grid-mains">
          {(['st', 'm'] as const).map((main, index) => {
            const base = `/main/${main}`
            const meter =
              main === 'st'
                ? Math.max(busMeters[22] ?? 0, busMeters[23] ?? 0)
                : (busMeters[24] ?? 0)
            return (
              <Strip
                key={main}
                id={index + 1}
                label={main === 'st' ? 'LR' : 'MC'}
                name={mainName(params, main)}
                colorIndex={0}
                fader={numberAt(params, `${base}/mix/fader`, 0.75)}
                on={boolAt(params, `${base}/mix/on`, true)}
                meter={meter}
                disabled={!canMix}
                onFader={(value) =>
                  send(`${base}/mix/fader`, [OSC.f(value)])
                }
                onToggle={() =>
                  send(
                    `${base}/mix/on`,
                    [OSC.i(boolAt(params, `${base}/mix/on`, true) ? 0 : 1)],
                    true,
                  )
                }
                flowsId={`main:${main}`}
                flowsLabel={mainName(params, main)}
              />
            )
          })}
        </div>
      ) : null}

      {tab === 'dca' ? (
        <div className="strip-grid strip-grid-small">
          {Array.from({ length: 8 }, (_, index) => {
            const id = index + 1
            const base = dcaBase(id)
            const meter = dcaMeter(id, params, channelMeters)
            return (
              <Strip
                key={id}
                id={id}
                label={`D${id}`}
                name={dcaName(params, id)}
                colorIndex={numberAt(params, `${base}/config/color`, 0)}
                fader={numberAt(params, `${base}/fader`, 0.75)}
                on={boolAt(params, `${base}/on`, true)}
                meter={meter}
                disabled={!canMix}
                onFader={(value) => send(`${base}/fader`, [OSC.f(value)])}
                onToggle={() =>
                  send(
                    `${base}/on`,
                    [OSC.i(boolAt(params, `${base}/on`, true) ? 0 : 1)],
                    true,
                  )
                }
                onSpill={() => requestSpill('dca', id)}
                spillTitle={`Spill channels in ${dcaName(params, id)}`}
              />
            )
          })}
        </div>
      ) : null}

      {tab === 'fx' ? (
        <div className="fx-grid">
          {Array.from({ length: 8 }, (_, index) => {
            const id = index + 1
            const values = meters[9] ?? []
            const level = Math.max(
              values[index * 4] ?? 0,
              values[index * 4 + 1] ?? 0,
              values[index * 4 + 2] ?? 0,
              values[index * 4 + 3] ?? 0,
            )
            const type = stringAt(params, `/fx/${pad2(id)}/type`, 'Empty')
            return (
              <article className="fx-card" key={id}>
                <div className="fx-card-head">
                  <span className="strip-number">FX {pad2(id)}</span>
                  <div className="fx-card-tools">
                    <FlowsButton nodeId={`fx:${id}`} label={`FX ${pad2(id)}`} />
                    <Meter level={level} />
                  </div>
                </div>
                <h3>{type}</h3>
                <p>Insert / effect slot {id}</p>
                <span className="fx-slot">SLOT {id}</span>
              </article>
            )
          })}
        </div>
      ) : null}

      </div>

      {selected ? (
        <DetailPanel
          kind={selected.kind}
          id={selected.id}
          params={params}
          role={role}
          canMix={role === 'operator' || role === 'admin'}
          ready={ready}
          docked={docked}
          onToggleDock={() => setDocked((value) => !value)}
          onOpenEditor={(panel) =>
            setEqOpen({ kind: selected.kind, id: selected.id, panel })
          }
          onClose={() => setSelected(null)}
          send={send}
        />
      ) : null}

      {eqOpen ? (
        <ChannelEqModal
          kind={eqOpen.kind}
          id={eqOpen.id}
          initialPanel={eqOpen.panel}
          base={
            eqOpen.kind === 'channel'
              ? channelBase(eqOpen.id)
              : eqOpen.kind === 'bus'
                ? busBase(eqOpen.id)
                : auxBase(eqOpen.id)
          }
          name={
            eqOpen.kind === 'channel'
              ? channelName(params, eqOpen.id)
              : eqOpen.kind === 'bus'
                ? busName(params, eqOpen.id)
                : auxName(params, eqOpen.id)
          }
          params={params}
          canMix={role === 'operator' || role === 'admin'}
          ready={ready}
          onClose={() => setEqOpen(null)}
          send={send}
        />
      ) : null}
    </div>
  )
}

function dcaMeter(
  id: number,
  params: ParamMap,
  channelMeters: number[],
): number {
  let level = 0
  for (let channel = 1; channel <= 32; channel += 1) {
    const mask = numberAt(params, `${channelBase(channel)}/grp/dca`, 0)
    if ((mask & (1 << (id - 1))) !== 0) {
      level = Math.max(level, channelMeters[channel - 1] ?? 0)
    }
  }
  return level
}
