import { useEffect, useState } from 'react'
import type { ParamArg, Role } from '../../../../packages/core/xremote.ts'
import { OSC } from '../api.ts'
import { FlowsButton } from '../flows/FlowsContext.tsx'
import {
  numberAt,
  pad2,
  sourceLabel,
  stringAt,
  type ParamMap,
} from '../params.ts'

interface RoutingViewProps {
  params: ParamMap
  role: Role
  ready: boolean
  send(address: string, args: ParamArg[], immediate?: boolean): void
}

const INPUT_ADDRESSES = [
  ['/config/routing/IN/1-8', 'Inputs 1–8'],
  ['/config/routing/IN/9-16', 'Inputs 9–16'],
  ['/config/routing/IN/17-24', 'Inputs 17–24'],
  ['/config/routing/IN/25-32', 'Inputs 25–32'],
  ['/config/routing/IN/AUX', 'Aux inputs'],
] as const

const OUTPUT_ADDRESSES = [
  ['/config/routing/OUT/1-4', 'Outputs 1–4'],
  ['/config/routing/OUT/5-8', 'Outputs 5–8'],
  ['/config/routing/OUT/9-12', 'Outputs 9–12'],
  ['/config/routing/OUT/13-16', 'Outputs 13–16'],
  ['/config/routing/OUT/AUX', 'Aux outputs'],
  ['/config/routing/OUT/P16', 'P16 outputs'],
] as const

const INPUT_CANDIDATES = buildInputCandidates()

export function RoutingView({
  params,
  role,
  ready,
  send,
}: RoutingViewProps) {
  const canAdmin = role === 'admin' && ready

  return (
    <div className="routing-view">
      <div className="section-head">
        <div>
          <h2>Routing &amp; configuration</h2>
          <p>
            Input and output blocks as reported by the desk. Changes are written
            immediately.
          </p>
        </div>
        <span className={`role-badge role-${role}`}>
          {canAdmin ? 'Editing enabled' : 'Read only'}
        </span>
      </div>

      <div className="panel-grid">
        <section className="panel">
          <div className="panel-head">
            <h3>Input blocks</h3>
            <span>Local, AES50, card and USB</span>
          </div>
          <div className="route-list">
            {INPUT_ADDRESSES.map(([address, label]) => {
              const value = stringAt(params, address, '—')
              return (
                <div className="route-row" key={address}>
                  <label htmlFor={address}>{label}</label>
                  <select
                    id={address}
                    value={value}
                    disabled={!canAdmin}
                    onChange={(event) =>
                      send(address, [OSC.s(event.target.value)], true)
                    }
                  >
                    {value === '—' ? (
                      <option value="—" disabled>
                        —
                      </option>
                    ) : null}
                    {!INPUT_CANDIDATES.includes(value) && value !== '—' ? (
                      <option value={value}>{value}</option>
                    ) : null}
                    {INPUT_CANDIDATES.map((candidate) => (
                      <option key={candidate} value={candidate}>
                        {candidate}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>
          <p className="hint">
            Block names follow the X32 conventions: AN = local analogue, A/B =
            AES50, CARD = expansion card, UIN = USB.
          </p>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Output blocks</h3>
            <span>Free-form block names</span>
          </div>
          <div className="route-list">
            {OUTPUT_ADDRESSES.map(([address, label]) => (
              <RouteText
                key={address}
                address={address}
                label={label}
                value={stringAt(params, address, '')}
                disabled={!canAdmin}
                send={send}
              />
            ))}
          </div>
          <p className="hint">
            The full 16-output patch is shown below. Use the OSC console for
            per-output source changes.
          </p>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Console mode</h3>
            <span>Read at connect time</span>
          </div>
          <div className="route-list">
            <div className="route-row">
              <label htmlFor="mono-mode">Mono mode</label>
              <select
                id="mono-mode"
                value={numberAt(params, '/config/mono/mode', 0)}
                disabled={!canAdmin}
                onChange={(event) =>
                  send(
                    '/config/mono/mode',
                    [OSC.i(Number(event.target.value))],
                    true,
                  )
                }
              >
                <option value={0}>L/R + Mono</option>
                <option value={1}>LCR</option>
              </select>
            </div>
            <div className="route-row">
              <label htmlFor="routing-mode">Routing mode</label>
              <select
                id="routing-mode"
                value={numberAt(params, '/config/routing/routswitch', 0)}
                disabled={!canAdmin}
                onChange={(event) =>
                  send(
                    '/config/routing/routswitch',
                    [OSC.i(Number(event.target.value))],
                    true,
                  )
                }
              >
                <option value={0}>REC</option>
                <option value={1}>PLAY</option>
              </select>
            </div>
          </div>
        </section>

        <section className="panel panel-wide">
          <div className="panel-head">
            <h3>Output patch</h3>
            <span>Physical output → source</span>
          </div>
          <div className="output-grid">
            {Array.from({ length: 16 }, (_, index) => {
              const id = index + 1
              const source = numberAt(
                params,
                `/outputs/main/${pad2(id)}/src`,
                0,
              )
              return (
                <div className="output-cell" key={id}>
                  <span>Out {pad2(id)}</span>
                  <strong>{sourceLabel(source)}</strong>
                  <small>src {source}</small>
                  <FlowsButton
                    nodeId={`out:${id}`}
                    label={`Output ${pad2(id)}`}
                    className="cell-flows"
                  />
                </div>
              )
            })}
          </div>
        </section>

        <section className="panel panel-wide">
          <div className="panel-head">
            <h3>Channel sources</h3>
            <span>Input index → label</span>
          </div>
          <div className="source-grid">
            {Array.from({ length: 32 }, (_, index) => {
              const id = index + 1
              const source = numberAt(
                params,
                `/ch/${pad2(id)}/config/source`,
                0,
              )
              return (
                <div className="source-cell" key={id}>
                  <span>Ch {pad2(id)}</span>
                  <strong>{sourceLabel(source)}</strong>
                  <small>src {source}</small>
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

function RouteText({
  address,
  label,
  value,
  disabled,
  send,
}: {
  address: string
  label: string
  value: string
  disabled: boolean
  send(address: string, args: ParamArg[], immediate?: boolean): void
}) {
  const [draft, setDraft] = useState(value)

  useEffect(() => setDraft(value), [value])

  const apply = () => {
    if (disabled) return
    const next = draft.trim()
    if (next !== value) send(address, [OSC.s(next)], true)
  }

  return (
    <div className="route-row">
      <label htmlFor={address}>{label}</label>
      <div className="route-input">
        <input
          id={address}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') apply()
          }}
        />
        <button type="button" className="ghost" disabled={disabled} onClick={apply}>
          Set
        </button>
      </div>
    </div>
  )
}

function buildInputCandidates(): string[] {
  const out: string[] = []
  for (let start = 1; start <= 32; start += 8) {
    out.push(`AN${start}-${start + 7}`)
  }
  for (const bank of ['A', 'B']) {
    for (let start = 1; start <= 48; start += 8) {
      out.push(`${bank}${start}-${start + 7}`)
    }
  }
  for (let start = 1; start <= 32; start += 8) {
    out.push(`CARD${start}-${start + 7}`)
    out.push(`UIN${start}-${start + 7}`)
  }
  out.push('AUX1-6')
  return out
}
