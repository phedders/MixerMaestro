import { useEffect, useMemo, useRef, useState } from 'react'
import type { ParamEntry } from '../../../../packages/core/xremote.ts'
import { formatDb } from '../../../../packages/core/level.ts'
import { api, OSC } from '../api.ts'
import { pad2, type ParamMap } from '../params.ts'
import { configAddresses } from './ChannelConfig.tsx'
import { DynamicsGraph } from './DynamicsGraph.tsx'

const EQ_TYPES = ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut']
const RATIOS = [1.1, 1.3, 1.5, 2, 2.5, 3, 4, 5, 7, 10, 20, 100]
const HP_SLOPES = [12, 18, 24]
const MIN_FREQ = 20
const MAX_FREQ = 20000
const MIN_GAIN = -15
const MAX_GAIN = 15
const MIN_Q = 0.3
const MAX_Q = 10

const BAND_COLORS = [
  '#f06c9b',
  '#f2b544',
  '#b08cf0',
  '#57c7d4',
  '#8fd14f',
  '#f28b44',
]

const GRAPH_WIDTH = 1000
const GRAPH_HEIGHT = 440
const GRAPH_LEFT = 56
const GRAPH_RIGHT = 22
const GRAPH_TOP = 20
const GRAPH_BOTTOM = 34
const PLOT_WIDTH = GRAPH_WIDTH - GRAPH_LEFT - GRAPH_RIGHT
const PLOT_HEIGHT = GRAPH_HEIGHT - GRAPH_TOP - GRAPH_BOTTOM

interface EqBand {
  index: number
  type: number
  typeLabel: string
  freq: number
  gain: number
  q: number
}

export type EqEditorPanel = 'eq' | 'lowcut' | 'gate' | 'comp'

interface ChannelEqModalProps {
  kind: 'channel' | 'bus' | 'aux'
  initialPanel?: EqEditorPanel
  id: number
  base: string
  name: string
  params: ParamMap
  canMix: boolean
  ready: boolean
  onClose(): void
  send(address: string, args: ReturnType<typeof OSC.f>[], immediate?: boolean): void
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function clamp01(value: number): number {
  return clamp(value, 0, 1)
}

function rawToLinear(raw: number, min: number, max: number): number {
  return min + clamp01(raw) * (max - min)
}

function rawToLog(raw: number, min: number, max: number): number {
  return min * Math.pow(max / min, clamp01(raw))
}

function linearToRaw(value: number, min: number, max: number): number {
  if (max === min) return 0
  return clamp01((value - min) / (max - min))
}

function logToRaw(value: number, min: number, max: number): number {
  if (value <= 0 || min <= 0 || max <= 0) return 0
  return clamp01(Math.log(value / min) / Math.log(max / min))
}

function readRaw(params: ParamMap, address: string, fallback = 0): number {
  const value = params.get(address)?.args[0]?.value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function readBool(params: ParamMap, address: string, fallback = false): boolean {
  const value = params.get(address)?.args[0]?.value
  if (typeof value === 'string') {
    if (/^(on|true|1)$/i.test(value)) return true
    if (/^(off|false|0)$/i.test(value)) return false
  }
  return readRaw(params, address, fallback ? 1 : 0) !== 0
}

function formatHz(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 1000
    ? `${(value / 1000).toFixed(2)} kHz`
    : `${Math.round(value)} Hz`
}

function formatMs(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`
}

function freqToX(freq: number): number {
  const ratio =
    Math.log(clamp(freq, MIN_FREQ, MAX_FREQ) / MIN_FREQ) /
    Math.log(MAX_FREQ / MIN_FREQ)
  return GRAPH_LEFT + ratio * PLOT_WIDTH
}

function xToFreq(x: number): number {
  const ratio = clamp((x - GRAPH_LEFT) / PLOT_WIDTH, 0, 1)
  return MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, ratio)
}

function dbToY(db: number): number {
  return (
    GRAPH_TOP +
    ((MAX_GAIN - clamp(db, MIN_GAIN, MAX_GAIN)) / (MAX_GAIN - MIN_GAIN)) *
      PLOT_HEIGHT
  )
}

function yToDb(y: number): number {
  const ratio = clamp((y - GRAPH_TOP) / PLOT_HEIGHT, 0, 1)
  return MAX_GAIN - ratio * (MAX_GAIN - MIN_GAIN)
}

export function bandResponseDb(band: EqBand, freq: number): number {
  const f = clamp(freq, MIN_FREQ, MAX_FREQ)
  const ratio = f / band.freq
  const gain = band.gain

  if (Math.abs(gain) < 0.001) return 0

  if (band.type === 0 || band.type === 5) {
    const slope = band.type === 0 ? -1 : 1
    const attenuation = 18 * Math.log10(1 + Math.pow(1 / Math.max(ratio, 0.001), 2))
    return slope < 0 ? -attenuation : -18 * Math.log10(1 + Math.pow(ratio, 2))
  }

  if (band.type === 1 || band.type === 4) {
    const shelf = band.type === 1 ? 1 : 0
    const x = Math.log2(ratio)
    const curve = shelf ? 1 / (1 + Math.exp(2.2 * x)) : 1 / (1 + Math.exp(-2.2 * x))
    return gain * curve
  }

  const a = Math.pow(10, gain / 40)
  const q = Math.max(MIN_Q, band.q)
  const r2 = ratio * ratio
  const numerator = Math.sqrt(
    Math.pow(1 - r2, 2) + Math.pow((ratio * a) / q, 2),
  )
  const denominator = Math.sqrt(
    Math.pow(1 - r2, 2) + Math.pow(ratio / (a * q), 2),
  )
  return 20 * Math.log10(numerator / Math.max(denominator, 0.00001))
}

export function lowCutDb(
  freq: number,
  cutoff: number,
  slope: number,
  enabled: boolean,
): number {
  if (!enabled) return 0
  const order = Math.max(1, Math.round(slope / 6))
  const ratio = freq / Math.max(cutoff, 1)
  const magnitude =
    Math.pow(ratio, order) /
    Math.sqrt(1 + Math.pow(ratio, order * 2))
  return clamp(20 * Math.log10(Math.max(magnitude, 0.00001)), -48, 0)
}

export function combinedDb(
  bands: EqBand[],
  freq: number,
  lowCut?: { on: boolean; freq: number; slope: number },
): number {
  return (
    bands.reduce((total, band) => total + bandResponseDb(band, freq), 0) +
    (lowCut ? lowCutDb(freq, lowCut.freq, lowCut.slope, lowCut.on) : 0)
  )
}

function curvePath(
  bands: EqBand[],
  useBand?: number,
  lowCut?: { on: boolean; freq: number; slope: number },
): string {
  const points: string[] = []
  const samples = 240
  for (let index = 0; index <= samples; index += 1) {
    const ratio = index / samples
    const freq = MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, ratio)
    const db =
      useBand === undefined
        ? combinedDb(bands, freq, lowCut)
        : bandResponseDb(bands[useBand], freq)
    points.push(
      `${index === 0 ? 'M' : 'L'} ${freqToX(freq).toFixed(2)} ${dbToY(db).toFixed(2)}`,
    )
  }
  return points.join(' ')
}

function fillPath(
  bands: EqBand[],
  lowCut?: { on: boolean; freq: number; slope: number },
): string {
  return `${curvePath(bands, undefined, lowCut)} L ${GRAPH_LEFT + PLOT_WIDTH} ${dbToY(0)} L ${GRAPH_LEFT} ${dbToY(0)} Z`
}

function ParamSlider({
  label,
  value,
  display,
  onChange,
  disabled,
  step = 0.001,
}: {
  label: string
  value: number
  display: string
  onChange(value: number): void
  disabled: boolean
  step?: number
}) {
  return (
    <label className="eq-control">
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={step}
        value={clamp01(value)}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output>{display}</output>
    </label>
  )
}

function ToggleChip({
  on,
  disabled,
  onClick,
  children,
}: {
  on: boolean
  disabled: boolean
  onClick(): void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className={`chip${on ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export function ChannelEqModal({
  kind,
  id,
  base,
  name,
  params,
  canMix,
  ready,
  initialPanel = 'eq',
  onClose,
  send,
}: ChannelEqModalProps) {
  const [config, setConfig] = useState<Map<string, ParamEntry>>(() => new Map())
  const [loading, setLoading] = useState(true)
  const [epoch, setEpoch] = useState(0)
  const [panel, setPanel] = useState<EqEditorPanel>(initialPanel)
  const [selectedBand, setSelectedBand] = useState(0)
  const [wide, setWide] = useState(false)
  const writable = canMix && ready
  const hasLowCut = kind === 'channel'
  const hasDynamics = kind !== 'aux'
  const bandCount = kind === 'bus' ? 6 : 4

  useEffect(() => {
    setPanel(initialPanel)
  }, [initialPanel])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1120px)')
    const update = () => setWide(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const merged = useMemo(() => {
    const map = new Map(config)
    for (const [address, entry] of params) map.set(address, entry)
    return map
  }, [config, params])

  const setRaw = (address: string, value: number, immediate = false) => {
    const next = clamp01(value)
    setConfig((previous) => {
      const map = new Map(previous)
      map.set(address, {
        address,
        args: [{ type: 'f', value: next }],
      })
      return map
    })
    send(address, [OSC.f(next)], immediate)
  }

  const setInt = (address: string, value: number) => {
    setConfig((previous) => {
      const map = new Map(previous)
      map.set(address, {
        address,
        args: [{ type: 'i', value }],
      })
      return map
    })
    send(address, [OSC.i(value)], true)
  }

  const toggle = (address: string, current: boolean) => {
    setInt(address, current ? 0 : 1)
  }

  const bands = useMemo<EqBand[]>(
    () =>
      Array.from({ length: bandCount }, (_, index) => {
        const band = index + 1
        const type = Math.round(readRaw(merged, `${base}/eq/${band}/type`, 2))
        return {
          index,
          type,
          typeLabel: EQ_TYPES[type] ?? 'PEQ',
          freq: rawToLog(readRaw(merged, `${base}/eq/${band}/f`, 0.5), MIN_FREQ, MAX_FREQ),
          gain: rawToLinear(readRaw(merged, `${base}/eq/${band}/g`, 0.5), MIN_GAIN, MAX_GAIN),
          q: rawToLog(readRaw(merged, `${base}/eq/${band}/q`, 0.5), MIN_Q, MAX_Q),
        }
      }),
    [merged, base, bandCount],
  )

  const eqOn = readBool(merged, `${base}/eq/on`)
  const lowCutOn = readBool(merged, `${base}/preamp/hpon`)
  const gateOn = readBool(merged, `${base}/gate/on`)
  const compOn = readBool(merged, `${base}/dyn/on`)
  const selected = bands[selectedBand] ?? bands[0]
  const gateThreshold = rawToLinear(
    readRaw(merged, `${base}/gate/thr`, 0.5),
    -80,
    0,
  )
  const gateRange = rawToLinear(
    readRaw(merged, `${base}/gate/range`, 0.5),
    3,
    60,
  )
  const compThreshold = rawToLinear(
    readRaw(merged, `${base}/dyn/thr`, 0.5),
    -60,
    0,
  )
  const ratioIndex = Math.round(readRaw(merged, `${base}/dyn/ratio`, 0))

  const updateBand = (band: number, patch: Partial<Pick<EqBand, 'freq' | 'gain' | 'q'>>) => {
    if (!writable) return
    if (patch.freq !== undefined) {
      setRaw(`${base}/eq/${band + 1}/f`, logToRaw(patch.freq, MIN_FREQ, MAX_FREQ))
    }
    if (patch.gain !== undefined) {
      setRaw(`${base}/eq/${band + 1}/g`, linearToRaw(patch.gain, MIN_GAIN, MAX_GAIN))
    }
    if (patch.q !== undefined) {
      setRaw(`${base}/eq/${band + 1}/q`, logToRaw(patch.q, MIN_Q, MAX_Q))
    }
  }

  const panels = hasDynamics && wide

  return (
    <div
      className="eq-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`${name} EQ and processing`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={`eq-modal-panel${panels ? ' is-wide' : ''}`}>
        <header className="eq-modal-head">
          <div>
            <p className="eyebrow">
              {kind === 'aux'
                ? 'Aux input'
                : kind === 'bus'
                  ? 'Mix bus'
                  : 'Channel'}{' '}
              {pad2(id)}
            </p>
            <h2>{name}</h2>
          </div>
          <div className="eq-modal-actions">
            <ToggleChip
              on={eqOn}
              disabled={!writable}
              onClick={() => toggle(`${base}/eq/on`, eqOn)}
            >
              EQ {eqOn ? 'ON' : 'OFF'}
            </ToggleChip>
            <button
              type="button"
              className="ghost"
              onClick={() => setEpoch((value) => value + 1)}
              disabled={loading}
            >
              {loading ? 'Reading…' : 'Reload'}
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label="Close EQ editor"
            >
              ×
            </button>
          </div>
        </header>

        {!panels ? (
          <nav className="eq-tabs" aria-label="Processing panels">
            <button
              type="button"
              className={panel === 'eq' ? 'is-active' : ''}
              onClick={() => setPanel('eq')}
            >
              EQ
            </button>
            {hasLowCut ? (
              <button
                type="button"
                className={panel === 'lowcut' ? 'is-active' : ''}
                onClick={() => setPanel('lowcut')}
              >
                Low cut
              </button>
            ) : null}
            {hasDynamics ? (
              <>
                <button
                  type="button"
                  className={panel === 'gate' ? 'is-active' : ''}
                  onClick={() => setPanel('gate')}
                >
                  Gate
                </button>
                <button
                  type="button"
                  className={panel === 'comp' ? 'is-active' : ''}
                  onClick={() => setPanel('comp')}
                >
                  Comp
                </button>
              </>
            ) : null}
          </nav>
        ) : null}

        <div className={`eq-modal-body${panels ? ' is-wide' : ''}`}>
          {(!panels && panel === 'eq') || panels ? (
            <div className="eq-main">
              <EqGraph
                bands={bands}
                selected={selectedBand}
                disabled={!writable}
                onSelect={setSelectedBand}
                onBandChange={updateBand}
                eqOn={eqOn}
                lowCut={{
                  on: lowCutOn,
                  freq: rawToLog(
                    readRaw(merged, `${base}/preamp/hpf`, 0.5),
                    20,
                    400,
                  ),
                  slope: HP_SLOPES[
                    Math.round(readRaw(merged, `${base}/preamp/hpslope`, 2))
                  ] ?? 12,
                }}
              />
              <div className="eq-band-bar">
                <div className="eq-band-picker">
                  {bands.map((band) => (
                    <button
                      key={band.index}
                      type="button"
                      className={`eq-band-chip${selectedBand === band.index ? ' is-active' : ''}`}
                      style={{ ['--band-color' as string]: BAND_COLORS[band.index] }}
                      onClick={() => setSelectedBand(band.index)}
                    >
                      <i />
                      {band.index + 1}
                    </button>
                  ))}
                </div>
                {selected ? (
                  <div className="eq-band-editor">
                    <select
                      value={selected.type}
                      disabled={!writable}
                      aria-label={`Band ${selected.index + 1} type`}
                      onChange={(event) =>
                        setInt(
                          `${base}/eq/${selected.index + 1}/type`,
                          Number(event.target.value),
                        )
                      }
                    >
                      {EQ_TYPES.map((label, index) => (
                        <option key={label} value={index}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <span>{formatHz(selected.freq)}</span>
                    <span>{formatDb(selected.gain)} dB</span>
                    <span>Q {selected.q.toFixed(2)}</span>
                  </div>
                ) : null}
              </div>
              <p className="eq-hint">
                Drag a band for frequency and gain. Scroll over a band to change Q.
              </p>
            </div>
          ) : null}

          {hasLowCut && (panels || panel === 'lowcut') ? (
            <section className="eq-side-card">
              <div className="eq-card-head">
                <h3>Low cut</h3>
                <ToggleChip
                  on={lowCutOn}
                  disabled={!writable || !hasLowCut}
                  onClick={() => toggle(`${base}/preamp/hpon`, lowCutOn)}
                >
                  {lowCutOn ? 'ON' : 'OFF'}
                </ToggleChip>
              </div>
              <ParamSlider
                label="Frequency"
                value={readRaw(merged, `${base}/preamp/hpf`, 0.5)}
                display={formatHz(
                  rawToLog(readRaw(merged, `${base}/preamp/hpf`, 0.5), 20, 400),
                )}
                disabled={!writable || !hasLowCut}
                onChange={(value) => setRaw(`${base}/preamp/hpf`, value)}
              />
              <label className="eq-select">
                <span>Slope</span>
                <select
                  value={Math.round(readRaw(merged, `${base}/preamp/hpslope`, 2))}
                  disabled={!writable || !hasLowCut}
                  onChange={(event) =>
                    setInt(`${base}/preamp/hpslope`, Number(event.target.value))
                  }
                >
                  {HP_SLOPES.map((slope, index) => (
                    <option key={slope} value={index}>
                      {slope} dB/oct
                    </option>
                  ))}
                </select>
              </label>
              <p className="eq-hint">
                High-pass filter on the input stage.
              </p>
            </section>
          ) : null}

          {hasDynamics && (panels || panel === 'gate') ? (
            <section className="eq-side-card">
              <div className="eq-card-head">
                <h3>Gate</h3>
                <ToggleChip
                  on={gateOn}
                  disabled={!writable || !hasDynamics}
                  onClick={() => toggle(`${base}/gate/on`, gateOn)}
                >
                  {gateOn ? 'ON' : 'OFF'}
                </ToggleChip>
              </div>
              <DynamicsGraph
                kind="gate"
                threshold={gateThreshold}
                range={gateRange}
                ratioIndex={ratioIndex}
                ratios={RATIOS}
                disabled={!writable || !hasDynamics}
                onChange={(patch) => {
                  if (patch.threshold !== undefined) {
                    setRaw(
                      `${base}/gate/thr`,
                      linearToRaw(patch.threshold, -80, 0),
                    )
                  }
                  if (patch.range !== undefined) {
                    setRaw(
                      `${base}/gate/range`,
                      linearToRaw(patch.range, 3, 60),
                    )
                  }
                }}
              />
              <p className="eq-hint">
                Drag the threshold or range handle.
              </p>
              <ParamSlider
                label="Range"
                value={readRaw(merged, `${base}/gate/range`, 0.5)}
                display={`${formatDb(gateRange)} dB`}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/gate/range`, value)}
              />
              <ParamSlider
                label="Attack"
                value={readRaw(merged, `${base}/gate/attack`, 0.5)}
                display={formatMs(rawToLinear(readRaw(merged, `${base}/gate/attack`, 0.5), 0, 120))}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/gate/attack`, value)}
              />
              <ParamSlider
                label="Hold"
                value={readRaw(merged, `${base}/gate/hold`, 0.5)}
                display={formatMs(rawToLog(readRaw(merged, `${base}/gate/hold`, 0.5), 0.02, 2000))}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/gate/hold`, value)}
              />
              <ParamSlider
                label="Release"
                value={readRaw(merged, `${base}/gate/release`, 0.5)}
                display={formatMs(rawToLog(readRaw(merged, `${base}/gate/release`, 0.5), 5, 4000))}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/gate/release`, value)}
              />
            </section>
          ) : null}

          {hasDynamics && (panels || panel === 'comp') ? (
            <section className="eq-side-card">
              <div className="eq-card-head">
                <h3>Compressor</h3>
                <ToggleChip
                  on={compOn}
                  disabled={!writable || !hasDynamics}
                  onClick={() => toggle(`${base}/dyn/on`, compOn)}
                >
                  {compOn ? 'ON' : 'OFF'}
                </ToggleChip>
              </div>
              <DynamicsGraph
                kind="compressor"
                threshold={compThreshold}
                range={0}
                ratioIndex={ratioIndex}
                ratios={RATIOS}
                disabled={!writable || !hasDynamics}
                onChange={(patch) => {
                  if (patch.threshold !== undefined) {
                    setRaw(
                      `${base}/dyn/thr`,
                      linearToRaw(patch.threshold, -60, 0),
                    )
                  }
                  if (patch.ratioIndex !== undefined) {
                    setInt(`${base}/dyn/ratio`, patch.ratioIndex)
                  }
                }}
              />
              <p className="eq-hint">
                Drag the threshold or ratio handle.
              </p>
              <label className="eq-select">
                <span>Ratio</span>
                <select
                  value={ratioIndex}
                  disabled={!writable || !hasDynamics}
                  onChange={(event) =>
                    setInt(`${base}/dyn/ratio`, Number(event.target.value))
                  }
                >
                  {RATIOS.map((ratio, index) => (
                    <option key={ratio} value={index}>
                      {ratio.toFixed(1)}:1
                    </option>
                  ))}
                </select>
              </label>
              <ParamSlider
                label="Attack"
                value={readRaw(merged, `${base}/dyn/attack`, 0.5)}
                display={formatMs(rawToLinear(readRaw(merged, `${base}/dyn/attack`, 0.5), 0, 120))}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/dyn/attack`, value)}
              />
              <ParamSlider
                label="Release"
                value={readRaw(merged, `${base}/dyn/release`, 0.5)}
                display={formatMs(rawToLog(readRaw(merged, `${base}/dyn/release`, 0.5), 5, 4000))}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/dyn/release`, value)}
              />
              <ParamSlider
                label="Mix"
                value={readRaw(merged, `${base}/dyn/mix`, 1)}
                display={`${Math.round(rawToLinear(readRaw(merged, `${base}/dyn/mix`, 1), 0, 100))}%`}
                disabled={!writable || !hasDynamics}
                onChange={(value) => setRaw(`${base}/dyn/mix`, value)}
              />
            </section>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function EqGraph({
  bands,
  selected,
  disabled,
  onSelect,
  onBandChange,
  eqOn,
  lowCut,
}: {
  bands: EqBand[]
  selected: number
  disabled: boolean
  onSelect(index: number): void
  onBandChange(
    index: number,
    patch: Partial<Pick<EqBand, 'freq' | 'gain' | 'q'>>,
  ): void
  eqOn: boolean
  lowCut: { on: boolean; freq: number; slope: number }
}) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const frequencies = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
  const gains = [-15, -10, -5, 0, 5, 10, 15]

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      const handle = target.closest('[data-eq-band]')
      if (!handle) return
      event.preventDefault()
      if (disabled) return
      const index = Number(handle.getAttribute('data-eq-band'))
      const band = bands[index]
      if (!band) return
      onBandChange(index, {
        q: clamp(
          band.q * Math.exp(-event.deltaY * 0.0015),
          MIN_Q,
          MAX_Q,
        ),
      })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [bands, disabled, onBandChange])

  const eventPoint = (event: React.PointerEvent<SVGCircleElement>) => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * GRAPH_WIDTH
    const y = ((event.clientY - rect.top) / rect.height) * GRAPH_HEIGHT
    return { x, y }
  }

  const dragBand = (event: React.PointerEvent<SVGCircleElement>, index: number) => {
    if (disabled) return
    const point = eventPoint(event)
    if (!point) return
    onBandChange(index, {
      freq: xToFreq(point.x),
      gain: yToDb(point.y),
    })
  }

  return (
    <div className="eq-graph-wrap">
      <svg
        ref={svgRef}
        className="eq-graph"
        viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
        role="img"
        aria-label="Parametric EQ response"
      >
        <defs>
          <linearGradient id="eq-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#57c7d4" stopOpacity="0.22" />
            <stop offset="0.5" stopColor="#57c7d4" stopOpacity="0.04" />
            <stop offset="1" stopColor="#57c7d4" stopOpacity="0" />
          </linearGradient>
        </defs>

        <rect
          x={GRAPH_LEFT}
          y={GRAPH_TOP}
          width={PLOT_WIDTH}
          height={PLOT_HEIGHT}
          rx={6}
          fill="#0b1012"
        />

        {frequencies.map((freq) => {
          const x = freqToX(freq)
          return (
            <g key={`f-${freq}`}>
              <line
                x1={x}
                y1={GRAPH_TOP}
                x2={x}
                y2={GRAPH_TOP + PLOT_HEIGHT}
                stroke="#253036"
                strokeWidth="1"
              />
              <text
                x={x}
                y={GRAPH_TOP + PLOT_HEIGHT + 17}
                textAnchor="middle"
                fill="#69777d"
                fontFamily="ui-monospace, monospace"
                fontSize="10"
              >
                {freq >= 1000 ? `${freq / 1000}k` : freq}
              </text>
            </g>
          )
        })}

        {gains.map((gain) => {
          const y = dbToY(gain)
          return (
            <g key={`g-${gain}`}>
              <line
                x1={GRAPH_LEFT}
                y1={y}
                x2={GRAPH_LEFT + PLOT_WIDTH}
                y2={y}
                stroke={gain === 0 ? '#45575f' : '#253036'}
                strokeWidth={gain === 0 ? 1.4 : 1}
              />
              <text
                x={GRAPH_LEFT - 12}
                y={y + 3}
                textAnchor="end"
                fill="#69777d"
                fontFamily="ui-monospace, monospace"
                fontSize="10"
              >
                {gain > 0 ? `+${gain}` : gain}
              </text>
            </g>
          )
        })}

        <path
          d={fillPath(bands, lowCut)}
          fill="url(#eq-fill)"
          opacity={eqOn ? 1 : 0.25}
        />

        {lowCut.on ? (
          <path
            d={curvePath(bands, undefined, lowCut)}
            fill="none"
            stroke="#f06c9b"
            strokeOpacity="0.22"
            strokeWidth="1.4"
          />
        ) : null}

        {bands.map((band) => (
          <path
            key={`band-${band.index}`}
            d={curvePath(bands, band.index)}
            fill="none"
            stroke={BAND_COLORS[band.index]}
            strokeOpacity={eqOn ? 0.32 : 0.12}
            strokeWidth="1.4"
          />
        ))}

        <path
          d={curvePath(bands, undefined, lowCut)}
          fill="none"
          stroke={eqOn ? '#e0c341' : '#69777d'}
          strokeWidth="2.2"
          opacity={eqOn ? 1 : 0.55}
        />

        {bands.map((band) => {
          const x = freqToX(band.freq)
          const y = dbToY(band.gain)
          return (
            <g
              key={`handle-${band.index}`}
              className={`eq-handle${selected === band.index ? ' is-selected' : ''}`}
              opacity={eqOn ? 1 : 0.55}
            >
              <circle
                cx={x}
                cy={y}
                r={selected === band.index ? 11 : 9}
                fill={BAND_COLORS[band.index]}
                stroke="#0c1112"
                strokeWidth="2"
                data-eq-band={band.index}
                style={{ cursor: disabled ? 'default' : 'grab' }}
                onPointerDown={(event) => {
                  if (disabled) return
                  event.stopPropagation()
                  event.currentTarget.setPointerCapture(event.pointerId)
                  setDragging(band.index)
                  onSelect(band.index)
                }}
                onPointerMove={(event) => {
                  if (dragging === band.index) dragBand(event, band.index)
                }}
                onPointerUp={(event) => {
                  if (dragging === band.index) {
                    event.currentTarget.releasePointerCapture(event.pointerId)
                    setDragging(null)
                  }
                }}
              />
              <text
                x={x}
                y={y + 3.5}
                textAnchor="middle"
                fill="#081012"
                fontFamily="ui-monospace, monospace"
                fontSize="9"
                fontWeight="700"
                pointerEvents="none"
              >
                {band.index + 1}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
