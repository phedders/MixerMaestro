import { useMemo, useRef, useState } from 'react'
import type { FlowGraph } from '../../../../packages/core/types.ts'
import {
  INPUT_BANKS,
  OUTPUT_BANKS,
  channelPlaceholder,
  createDefaultIoConfig,
  inputBanksFor,
  ioUsage,
  isIoDone,
  normalizeIoConfig,
  setIoDone,
  unitsFor,
  type BankDef,
  type IoBank,
  type IoConfig,
  type IoKind,
} from '../lib/io.ts'
import { buildIoReport, renderIoReportHtml } from '../lib/io-report.ts'

interface IoConfigPageProps {
  config: IoConfig
  onChange: (config: IoConfig) => void
  graph: FlowGraph | null
}

function downloadJson(config: IoConfig) {
  const blob = new Blob([`${JSON.stringify(config, null, 2)}\n`], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  const name = config.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
  anchor.href = url
  anchor.download = `${name || 'x32-io-names'}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

function printIoReport(config: IoConfig, graph: FlowGraph | null, onError: (message: string) => void) {
  const report = buildIoReport(config, graph)
  if (report.totalCount === 0) {
    onError('Add at least one I/O name or used connection before printing.')
    return
  }
  const win = window.open('', '_blank', 'width=1100,height=820')
  if (!win) {
    onError('Allow pop-ups to open the PDF report window.')
    return
  }
  win.document.write(renderIoReportHtml(report))
  win.document.close()
  win.focus()
  window.setTimeout(() => win.print(), 350)
}

export function IoConfigPage({
  config: storedConfig,
  onChange,
  graph,
}: IoConfigPageProps) {
  const [kind, setKind] = useState<IoKind>('inputs')
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const usage = graph ? ioUsage(graph) : new Map<string, string[]>()
  const aes50 = graph?.console.aes50
  const config = useMemo(
    () => normalizeIoConfig(storedConfig, aes50),
    [storedConfig, aes50],
  )
  const defs = kind === 'inputs' ? inputBanksFor(aes50) : OUTPUT_BANKS

  function updateBank(bankId: string, update: (bank: IoBank) => IoBank) {
    const banks = config[kind] as unknown as Record<string, IoBank>
    onChange({
      ...config,
      [kind]: { ...banks, [bankId]: update(banks[bankId]) },
    })
  }

  function updateUnitName(
    bankId: string,
    unitIndex: number,
    name: string,
  ) {
    updateBank(bankId, (bank) => ({
      ...bank,
      units: bank.units.map((unit, index) =>
        index === unitIndex ? { ...unit, name } : unit,
      ),
    }))
  }

  function updateChannel(
    bankId: string,
    unitIndex: number,
    channelIndex: number,
    name: string,
  ) {
    updateBank(bankId, (bank) => ({
      ...bank,
      units: bank.units.map((unit, index) =>
        index === unitIndex
          ? {
              ...unit,
              channels: unit.channels.map((value, position) =>
                position === channelIndex ? name : value,
              ),
            }
          : unit,
      ),
    }))
  }

  function autoName(def: BankDef, unitIndex: number) {
    const unit = unitsFor(def)[unitIndex]
    updateBank(def.id, (bank) => {
      const current = bank.units[unitIndex]
      const prefix =
        current.name && current.name !== unit.defaultName
          ? current.name
          : def.channelPrefix

      return {
        ...bank,
        units: bank.units.map((item, index) =>
          index === unitIndex
            ? {
                ...item,
                channels: item.channels.map(
                  (_, position) => `${prefix} ${unit.start + position}`,
                ),
              }
            : item,
        ),
      }
    })
  }

  function clearUnit(bankId: string, unitIndex: number) {
    updateBank(bankId, (bank) => ({
      ...bank,
      units: bank.units.map((unit, index) =>
        index === unitIndex
          ? { ...unit, channels: unit.channels.map(() => '') }
          : unit,
      ),
    }))
  }

  function clearBank(bankId: string) {
    updateBank(bankId, (bank) => ({
      ...bank,
      units: bank.units.map((unit) => ({
        ...unit,
        channels: unit.channels.map(() => ''),
      })),
    }))
  }

  async function loadFile(file: File) {
    try {
      const parsed = JSON.parse(await file.text()) as unknown
      onChange(normalizeIoConfig(parsed, aes50))
      setError(null)
    } catch {
      setError('That file is not valid JSON. Use a sheet saved by Mixer Maestro.')
    }
  }

  return (
    <section className="io-page" aria-label="Physical I/O names">
      <header className="io-header">
        <div>
          <span className="eyebrow">I/O names</span>
          <h2>Physical I/O sheet</h2>
          <p>
            The console cannot store socket or stage-unit names. This sheet lives
            in Mixer Maestro, applies to the flow diagram, and is saved separately as
            JSON.
          </p>
        </div>

        <div className="io-actions">
          <label className="sheet-name">
            <span className="field-label">Sheet name</span>
            <input
              value={config.name}
              onChange={(event) =>
                onChange({ ...config, name: event.target.value })
              }
            />
          </label>
          <button
            type="button"
            className="primary-button"
            onClick={() => downloadJson(config)}
          >
            Save JSON
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => fileRef.current?.click()}
          >
            Load JSON
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => printIoReport(config, graph, setError)}
          >
            Print / PDF
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => onChange({ ...config, done: {} })}
          >
            Clear plan
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => {
              if (
                window.confirm(
                  'Reset all I/O names? Save the sheet first if you need it.',
                )
              ) {
                onChange(createDefaultIoConfig(config.name, aes50))
              }
            }}
          >
            Reset sheet
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="file-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void loadFile(file)
            }}
          />
        </div>
      </header>

      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="io-toolbar">
        <div className="io-tabs" role="tablist" aria-label="Inputs or outputs">
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'inputs'}
            className={kind === 'inputs' ? 'is-active' : ''}
            onClick={() => setKind('inputs')}
          >
            Inputs
            <span>
              {INPUT_BANKS.reduce((total, bank) => total + bank.channels, 0)}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'outputs'}
            className={kind === 'outputs' ? 'is-active' : ''}
            onClick={() => setKind('outputs')}
          >
            Outputs
            <span>
              {OUTPUT_BANKS.reduce((total, bank) => total + bank.channels, 0)}
            </span>
          </button>
        </div>

        <p className="io-hint">
          Names and ticked connections are saved in this browser automatically.
          Tick as ports are implemented, then use Print / PDF for the report.
        </p>
      </div>

      <div className="io-banks">
        {defs.map((def) => {
          const bank = (config[kind] as unknown as Record<string, IoBank>)[def.id]
          if (!bank) return null

          return (
            <details className="io-bank" key={def.id} open>
              <summary>
                <span className="io-bank-title">{def.label}</span>
                <span className="io-bank-meta">
                  {def.channels} {kind === 'inputs' ? 'inputs' : 'outputs'}
                </span>
              </summary>

              <div className="io-bank-body">
                <div className="io-bank-row">
                  <label>
                    <span className="field-label">Bank name</span>
                    <input
                      className="io-name-input"
                      value={bank.name}
                      onChange={(event) =>
                        updateBank(def.id, (current) => ({
                          ...current,
                          name: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => clearBank(def.id)}
                  >
                    Clear channel names
                  </button>
                </div>

                <div className="io-units">
                  {unitsFor(def).map((unit) => {
                    const data = bank.units[unit.index]
                    if (!data) return null

                    return (
                      <section className="io-unit" key={unit.index}>
                        <div className="io-unit-head">
                          <span className="io-unit-range">
                            {unit.start}–{unit.end}
                          </span>
                          <input
                            className="io-unit-name"
                            value={data.name}
                            placeholder={unit.defaultName}
                            aria-label={`${def.label} unit ${unit.index + 1} name`}
                            onChange={(event) =>
                              updateUnitName(
                                def.id,
                                unit.index,
                                event.target.value,
                              )
                            }
                          />
                          <button
                            type="button"
                            className="ghost-button"
                            onClick={() => autoName(def, unit.index)}
                          >
                            Auto-name
                          </button>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => clearUnit(def.id, unit.index)}
                          >
                            Clear
                          </button>
                        </div>

                        <div className="io-channels">
                          {data.channels.map((name, position) => {
                            const channel = unit.start + position
                            const key = `${kind === 'inputs' ? 'input' : 'output'}:${def.id}:${channel}`
                            const usedBy = usage.get(key)

                            const done = isIoDone(
                              config,
                              kind,
                              def.id,
                              channel,
                            )

                            return (
                              <div className="io-channel" key={channel}>
                                <span className="io-channel-number">
                                  {channel}
                                </span>
                                <input
                                  value={name}
                                  placeholder={channelPlaceholder(def, channel)}
                                  aria-label={`${def.label} ${channel} name`}
                                  onChange={(event) =>
                                    updateChannel(
                                      def.id,
                                      unit.index,
                                      position,
                                      event.target.value,
                                    )
                                  }
                                />
                                <input
                                  type="checkbox"
                                  className="io-done"
                                  checked={done}
                                  aria-label={`${def.label} ${channel} implemented`}
                                  title={done ? 'Implemented' : 'Mark implemented'}
                                  onChange={(event) =>
                                    onChange(
                                      setIoDone(
                                        config,
                                        kind,
                                        def.id,
                                        channel,
                                        event.target.checked,
                                      ),
                                    )
                                  }
                                />
                                {usedBy && usedBy.length > 0 ? (
                                  <small className="io-usage">
                                    {usedBy.join(', ')}
                                  </small>
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      </section>
                    )
                  })}
                </div>
              </div>
            </details>
          )
        })}
      </div>
    </section>
  )
}
