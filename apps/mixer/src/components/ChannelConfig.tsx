import { useEffect, useMemo, useState } from 'react'
import type { ParamArg, ParamEntry } from '../../../../packages/core/xremote.ts'
import { formatDb } from '../../../../packages/core/level.ts'
import { api, OSC } from '../api.ts'
import {
  boolAt,
  numberAt,
  sourceLabel,
  type ParamMap,
} from '../params.ts'

interface ChannelConfigProps {
  kind: 'channel' | 'bus' | 'aux'
  id: number
  base: string
  params: ParamMap
  canMix: boolean
  ready: boolean
  onOpenEditor?(panel: 'eq' | 'gate' | 'comp'): void
  send(address: string, args: ParamArg[], immediate?: boolean): void
}

function configAddresses(
  kind: 'channel' | 'bus' | 'aux',
  base: string,
): string[] {
  const bands = kind === 'bus' ? 6 : 4
  const addresses = [`${base}/eq/on`]

  if (kind !== 'aux') {
    addresses.push(
      `${base}/gate/on`,
      `${base}/gate/thr`,
      `${base}/gate/range`,
      `${base}/gate/attack`,
      `${base}/gate/hold`,
      `${base}/gate/release`,
      `${base}/dyn/on`,
      `${base}/dyn/mode`,
      `${base}/dyn/thr`,
      `${base}/dyn/ratio`,
      `${base}/dyn/attack`,
      `${base}/dyn/hold`,
      `${base}/dyn/release`,
      `${base}/dyn/mgain`,
      `${base}/dyn/mix`,
    )
  }

  if (kind !== 'bus') {
    addresses.push(`${base}/preamp/trim`, `${base}/preamp/invert`)
    if (kind !== 'aux') {
      addresses.push(
        `${base}/preamp/hpon`,
        `${base}/preamp/hpf`,
        `${base}/preamp/hpslope`,
      )
    }
  }

  for (let band = 1; band <= bands; band += 1) {
    addresses.push(
      `${base}/eq/${band}/type`,
      `${base}/eq/${band}/f`,
      `${base}/eq/${band}/g`,
      `${base}/eq/${band}/q`,
    )
  }

  return addresses
}

function boolValue(
  params: ParamMap,
  address: string,
  fallback = false,
): boolean {
  const value = params.get(address)?.args[0]?.value
  if (typeof value === 'string') {
    if (/^(on|true|1)$/i.test(value)) return true
    if (/^(off|false|0)$/i.test(value)) return false
  }
  return boolAt(params, address, fallback)
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function linear(value: number, min: number, max: number): number {
  return min + clampUnit(value) * (max - min)
}

function logarithmic(value: number, min: number, max: number): number {
  return min * Math.pow(max / min, clampUnit(value))
}

function configNumber(
  params: ParamMap,
  address: string,
): number | null {
  const value = params.get(address)?.args[0]?.value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function formatNumber(
  params: ParamMap,
  address: string,
  formatter: (value: number) => string,
): string {
  const value = configNumber(params, address)
  return value === null ? '—' : formatter(value)
}

function formatBoolValue(
  params: ParamMap,
  address: string,
  on = 'On',
  off = 'Off',
): string {
  if (!params.has(address)) return '—'
  return boolValue(params, address) ? on : off
}

function formatEnumValue(
  params: ParamMap,
  address: string,
  labels: string[],
): string {
  const value = configNumber(params, address)
  return value === null ? '—' : enumValue(value, labels)
}

function formatHz(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} kHz`
    : `${Math.round(value)} Hz`
}

function formatMs(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} s`
    : `${Math.round(value)} ms`
}

const RATIOS = [1.1, 1.3, 1.5, 2, 2.5, 3, 4, 5, 7, 10, 20, 100]
const EQ_TYPES = ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut']
const DYNAMICS_MODES = ['COMP', 'EXP']
const HP_SLOPES = [12, 18, 24]

function enumValue(
  value: number,
  labels: string[],
  fallback = '—',
): string {
  const index = Number.isFinite(value) ? Math.round(value) : -1
  return labels[index] ?? fallback
}

function formatRatio(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const index = Number.isInteger(value) ? value : -1
  const ratio = RATIOS[index] ?? value
  return `${ratio.toFixed(1)}:1`
}

function ConfigRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="config-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

export function ChannelConfig({
  kind,
  id,
  base,
  params,
  canMix,
  ready,
  onOpenEditor,
  send,
}: ChannelConfigProps) {
  const [config, setConfig] = useState<Map<string, ParamEntry>>(
    () => new Map(),
  )
  const [loading, setLoading] = useState(false)
  const [epoch, setEpoch] = useState(0)
  const writable = canMix && ready

  useEffect(() => {
    let cancelled = false
    const addresses = configAddresses(kind, base)
    setConfig(new Map())
    setLoading(true)

    void (async () => {
      const next = new Map<string, ParamEntry>()
      for (let index = 0; index < addresses.length; index += 6) {
        const batch = addresses.slice(index, index + 6)
        const results = await Promise.allSettled(
          batch.map((address) =>
            api.osc({ address, query: true, timeoutMs: 1200 }),
          ),
        )
        if (cancelled) return
        results.forEach((result, resultIndex) => {
          if (result.status === 'fulfilled' && result.value.entry) {
            next.set(batch[resultIndex], result.value.entry)
          }
        })
        setConfig(new Map(next))
      }
      if (!cancelled) setLoading(false)
    })()

    return () => {
      cancelled = true
    }
  }, [kind, id, base, epoch])

  const merged = useMemo(() => {
    const map = new Map(config)
    // Mirrored parameters are fresher than the one-shot config snapshot.
    for (const [address, entry] of params) map.set(address, entry)
    return map
  }, [config, params])

  const toggle = (address: string) => {
    if (!writable) return
    const value = boolValue(merged, address) ? 0 : 1
    setConfig((previous) => {
      const next = new Map(previous)
      next.set(address, {
        address,
        args: [{ type: 'i', value }],
      })
      return next
    })
    send(address, [OSC.i(value)], true)
  }

  const gateOn = boolValue(merged, `${base}/gate/on`)
  const dynOn = boolValue(merged, `${base}/dyn/on`)
  const eqOn = boolValue(merged, `${base}/eq/on`)
  const insertOn = boolAt(params, `${base}/insert/on`)
  const bands = kind === 'bus' ? 6 : 4

  return (
    <>
      <div className="config-status">
        <span className="hint">
          {loading ? 'Reading desk configuration…' : 'Desk configuration snapshot'}
        </span>
        <button
          type="button"
          className="link-button"
          onClick={() => setEpoch((value) => value + 1)}
          disabled={loading}
        >
          Reload
        </button>
      </div>

      {kind !== 'bus' ? (
        <section className="detail-section">
          <div className="config-head">
            <p className="eyebrow">Input stage</p>
            <span className="hint">
              {sourceLabel(numberAt(merged, `${base}/config/source`, 0))}
            </span>
          </div>
          <div className="config-grid">
            <ConfigRow
              label="Trim"
              value={formatNumber(
                merged,
                `${base}/preamp/trim`,
                (value) => `${formatDb(linear(value, -18, 18))} dB`,
              )}
            />
            <ConfigRow
              label="Invert"
              value={formatBoolValue(merged, `${base}/preamp/invert`)}
            />
            {kind !== 'aux' ? (
              <>
            <ConfigRow
              label="Low cut"
              value={`${formatBoolValue(
                merged,
                `${base}/preamp/hpon`,
              )} · ${formatNumber(
                merged,
                `${base}/preamp/hpf`,
                (value) => formatHz(logarithmic(value, 20, 400)),
              )}`}
            />
            <ConfigRow
              label="Slope"
              value={`${formatEnumValue(
                merged,
                `${base}/preamp/hpslope`,
                HP_SLOPES.map(String),
              )} dB/oct`}
            />
              </>
            ) : null}
          </div>
          <div className="toggle-row">
            <button
              type="button"
              className={`chip${
                boolValue(merged, `${base}/preamp/invert`) ? ' is-on' : ''
              }`}
              disabled={!writable}
              onClick={() => toggle(`${base}/preamp/invert`)}
            >
              Invert
            </button>
            {kind !== 'aux' ? (
            <button
              type="button"
              className={`chip${
                boolValue(merged, `${base}/preamp/hpon`) ? ' is-on' : ''
              }`}
              disabled={!writable}
              onClick={() => toggle(`${base}/preamp/hpon`)}
            >
              Low cut
            </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {kind !== 'aux' ? (
        <>
      <section className="detail-section">
        <div className="config-head">
          <p className="eyebrow">Gate</p>
          <div className="config-head-actions">
            {onOpenEditor ? (
              <button
                type="button"
                className="config-open"
                onClick={() => onOpenEditor('gate')}
                title="Open graphical gate editor"
              >
                Graph ↗
              </button>
            ) : null}
            <button
              type="button"
              className={`chip${gateOn ? ' is-on' : ''}`}
            disabled={!writable}
              onClick={() => toggle(`${base}/gate/on`)}
            >
              {gateOn ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
        <div className="config-grid">
          <ConfigRow
            label="Threshold"
            value={formatNumber(
              merged,
              `${base}/gate/thr`,
              (value) => `${formatDb(linear(value, -80, 0))} dB`,
            )}
          />
          <ConfigRow
            label="Range"
            value={formatNumber(
              merged,
              `${base}/gate/range`,
              (value) => `${formatDb(linear(value, 3, 60))} dB`,
            )}
          />
          <ConfigRow
            label="Attack"
            value={formatNumber(
              merged,
              `${base}/gate/attack`,
              (value) => formatMs(linear(value, 0, 120)),
            )}
          />
          <ConfigRow
            label="Hold"
            value={formatNumber(
              merged,
              `${base}/gate/hold`,
              (value) => formatMs(logarithmic(value, 0.02, 2000)),
            )}
          />
          <ConfigRow
            label="Release"
            value={formatNumber(
              merged,
              `${base}/gate/release`,
              (value) => formatMs(logarithmic(value, 5, 4000)),
            )}
          />
        </div>
      </section>

      <section className="detail-section">
        <div className="config-head">
          <p className="eyebrow">Dynamics</p>
          <div className="config-head-actions">
            {onOpenEditor ? (
              <button
                type="button"
                className="config-open"
                onClick={() => onOpenEditor('comp')}
                title="Open graphical compressor editor"
              >
                Graph ↗
              </button>
            ) : null}
            <button
              type="button"
              className={`chip${dynOn ? ' is-on' : ''}`}
            disabled={!writable}
              onClick={() => toggle(`${base}/dyn/on`)}
            >
              {dynOn ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
        <div className="config-grid">
          <ConfigRow
            label="Mode"
            value={formatEnumValue(
              merged,
              `${base}/dyn/mode`,
              DYNAMICS_MODES,
            )}
          />
          <ConfigRow
            label="Threshold"
            value={formatNumber(
              merged,
              `${base}/dyn/thr`,
              (value) => `${formatDb(linear(value, -60, 0))} dB`,
            )}
          />
          <ConfigRow
            label="Ratio"
            value={formatNumber(
              merged,
              `${base}/dyn/ratio`,
              (value) => formatRatio(value),
            )}
          />
          <ConfigRow
            label="Attack"
            value={formatNumber(
              merged,
              `${base}/dyn/attack`,
              (value) => formatMs(linear(value, 0, 120)),
            )}
          />
          <ConfigRow
            label="Release"
            value={formatNumber(
              merged,
              `${base}/dyn/release`,
              (value) => formatMs(logarithmic(value, 5, 4000)),
            )}
          />
          <ConfigRow
            label="Mix"
            value={formatNumber(
              merged,
              `${base}/dyn/mix`,
              (value) => `${Math.round(linear(value, 0, 100))}%`,
            )}
          />
        </div>
      </section>

        </>
      ) : null}

      {kind !== 'aux' ? (
      <section className="detail-section">
        <div className="config-head">
          <p className="eyebrow">Insert</p>
          <button
            type="button"
            className={`chip${insertOn ? ' is-on' : ''}`}
            disabled={!writable}
            onClick={() =>
              send(`${base}/insert/on`, [OSC.i(insertOn ? 0 : 1)], true)
            }
          >
            {insertOn ? 'ON' : 'BYPASS'}
          </button>
        </div>
        <div className="config-grid">
          <ConfigRow
            label="FX slot"
            value={String(numberAt(params, `${base}/insert/sel`, 0) || '—')}
          />
          <ConfigRow
            label="Position"
            value={
              numberAt(params, `${base}/insert/pos`, 0) === 0
                ? 'Pre'
                : 'Post'
            }
          />
        </div>
      </section>

      ) : null}

      <section className="detail-section">
        <div className="config-head">
          <p className="eyebrow">EQ</p>
          <div className="config-head-actions">
            {onOpenEditor ? (
              <button
                type="button"
                className="config-open"
                onClick={() => onOpenEditor('eq')}
                title="Open graphical EQ editor"
              >
                Graph ↗
              </button>
            ) : null}
            <button
              type="button"
              className={`chip${eqOn ? ' is-on' : ''}`}
            disabled={!writable}
              onClick={() => toggle(`${base}/eq/on`)}
            >
              {eqOn ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
        <div className="eq-list">
          {Array.from({ length: bands }, (_, index) => {
            const band = index + 1
            return (
              <div className="eq-band" key={band}>
                <span>{band}</span>
                <strong>
                  {formatEnumValue(
                    merged,
                    `${base}/eq/${band}/type`,
                    EQ_TYPES,
                  )}
                </strong>
                <span>
                  {formatNumber(
                    merged,
                    `${base}/eq/${band}/f`,
                    (value) => formatHz(logarithmic(value, 20, 20000)),
                  )}
                </span>
                <span>
                  {formatNumber(
                    merged,
                    `${base}/eq/${band}/g`,
                    (value) => `${formatDb(linear(value, -15, 15))} dB`,
                  )}
                </span>
                <span>
                  Q{' '}
                  {formatNumber(
                    merged,
                    `${base}/eq/${band}/q`,
                    (value) => logarithmic(value, 0.3, 10).toFixed(2),
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </section>
    </>
  )
}

export { configAddresses }
