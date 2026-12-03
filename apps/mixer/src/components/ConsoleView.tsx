import { useEffect, useMemo, useRef, useState } from 'react'
import type { ParamArg, ParamEntry } from '../../../../packages/core/xremote.ts'
import { api } from '../api.ts'
import type { ParamMap } from '../params.ts'

interface ConsoleViewProps {
  params: ParamMap
  notify(message: string, kind?: 'error' | 'warn' | 'info'): void
}

interface ArgRow {
  id: number
  type: 'i' | 'f' | 's'
  value: string
}

interface LogEntry {
  id: number
  at: number
  direction: 'tx' | 'rx' | 'error'
  text: string
}

let argID = 0
let logID = 0

export function ConsoleView({ params, notify }: ConsoleViewProps) {
  const [address, setAddress] = useState('/ch/01/mix/fader')
  const [args, setArgs] = useState<ArgRow[]>([])
  const [query, setQuery] = useState('')
  const [log, setLog] = useState<LogEntry[]>([])
  const [busy, setBusy] = useState(false)
  const logRef = useRef<HTMLDivElement | null>(null)

  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const all = [...params.values()].sort((a, b) =>
      a.address.localeCompare(b.address),
    )
    const filtered = needle
      ? all.filter((entry) => entry.address.toLowerCase().includes(needle))
      : all
    return filtered.slice(0, 400)
  }, [params, query])

  useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [log])

  const append = (entry: Omit<LogEntry, 'id' | 'at'>) => {
    setLog((previous) =>
      [
        ...previous.slice(-79),
        { ...entry, id: (logID += 1), at: Date.now() },
      ],
    )
  }

  const load = (entry: ParamEntry) => {
    setAddress(entry.address)
    setArgs(
      entry.args.map((arg) => ({
        id: (argID += 1),
        type: arg.type,
        value: String(arg.value),
      })),
    )
  }

  const buildArgs = (): ParamArg[] => {
    return args.map((arg, index) => {
      if (arg.type === 's') return { type: 's', value: arg.value }
      const value = Number(arg.value)
      if (!Number.isFinite(value)) {
        throw new Error(`argument ${index + 1} is not a number`)
      }
      if (arg.type === 'i' && !Number.isInteger(value)) {
        throw new Error(`argument ${index + 1} must be a whole number`)
      }
      return { type: arg.type, value }
    })
  }

  const run = async (mode: 'send' | 'query') => {
    if (!address.trim().startsWith('/')) {
      notify('Address must start with /')
      return
    }
    let payload: ParamArg[]
    try {
      payload = buildArgs()
    } catch (problem) {
      notify(problem instanceof Error ? problem.message : 'Bad arguments')
      return
    }
    if (mode === 'query' && payload.length > 0) {
      notify('Queries cannot carry arguments', 'warn')
      return
    }

    setBusy(true)
    const label = `${address}${payload.length ? ` ${formatArgs(payload)}` : ''}`
    append({ direction: 'tx', text: label })

    try {
      const response = await api.osc({
        address: address.trim(),
        args: mode === 'send' ? payload : [],
        query: mode === 'query',
      })
      if (response.entry) {
        append({
          direction: 'rx',
          text: `${response.entry.address} ${formatArgs(response.entry.args)}`,
        })
      } else if (mode === 'send') {
        append({ direction: 'rx', text: 'sent' })
      }
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : String(problem)
      append({ direction: 'error', text: message })
      notify(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="console-view">
      <div className="section-head">
        <div>
          <h2>OSC console</h2>
          <p>
            Raw access to every parameter. Arguments keep their OSC type, so an
            integer never becomes a float by accident.
          </p>
        </div>
        <span className="role-badge role-admin">Admin only</span>
      </div>

      <div className="console-layout">
        <section className="panel console-form">
          <div className="panel-head">
            <h3>Message</h3>
            <span>{args.length} argument{args.length === 1 ? '' : 's'}</span>
          </div>

          <label className="field">
            <span>Address</span>
            <input
              className="mono-input"
              value={address}
              spellCheck={false}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void run('send')
              }}
            />
          </label>

          <div className="arg-list">
            {args.map((arg, index) => (
              <div className="arg-row" key={arg.id}>
                <select
                  value={arg.type}
                  onChange={(event) => {
                    const type = event.target.value as ArgRow['type']
                    setArgs((previous) =>
                      previous.map((item) =>
                        item.id === arg.id ? { ...item, type } : item,
                      ),
                    )
                  }}
                >
                  <option value="f">float</option>
                  <option value="i">int</option>
                  <option value="s">string</option>
                </select>
                <input
                  className="mono-input"
                  value={arg.value}
                  placeholder={arg.type === 's' ? 'text' : 'number'}
                  onChange={(event) => {
                    const value = event.target.value
                    setArgs((previous) =>
                      previous.map((item) =>
                        item.id === arg.id ? { ...item, value } : item,
                      ),
                    )
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void run('send')
                  }}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove argument ${index + 1}`}
                  onClick={() =>
                    setArgs((previous) =>
                      previous.filter((item) => item.id !== arg.id),
                    )
                  }
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="ghost add-arg"
              onClick={() =>
                setArgs((previous) => [
                  ...previous,
                  { id: (argID += 1), type: 'f', value: '0' },
                ])
              }
            >
              + Add argument
            </button>
          </div>

          <div className="button-row">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run('send')}
            >
              Send
            </button>
            <button
              type="button"
              className="ghost"
              disabled={busy || args.length > 0}
              title={
                args.length > 0
                  ? 'Clear the arguments to read a value'
                  : 'Ask the desk for this value'
              }
              onClick={() => void run('query')}
            >
              Query
            </button>
          </div>
          <p className="hint">
            Write paths follow the role policy: mix parameters need operator,
            console settings need admin. You are an admin, so everything is open.
          </p>
        </section>

        <section className="panel console-log-panel">
          <div className="panel-head">
            <h3>Traffic</h3>
            <button
              type="button"
              className="ghost"
              onClick={() => setLog([])}
              disabled={log.length === 0}
            >
              Clear
            </button>
          </div>
          <div className="console-log" ref={logRef}>
            {log.length === 0 ? (
              <p className="empty-state">
                Send a message or query a parameter to see the result.
              </p>
            ) : (
              log.map((entry) => (
                <div className={`log-line log-${entry.direction}`} key={entry.id}>
                  <span className="log-time">{formatTime(entry.at)}</span>
                  <span className="log-dir">
                    {entry.direction === 'tx'
                      ? '→'
                      : entry.direction === 'rx'
                        ? '←'
                        : '!'}
                  </span>
                  <span className="log-text mono">{entry.text}</span>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="panel console-browser">
          <div className="panel-head">
            <h3>Parameter browser</h3>
            <span>{params.size} mirrored</span>
          </div>
          <input
            type="search"
            placeholder="Filter addresses…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="param-list">
            {entries.map((entry) => (
              <button
                type="button"
                className="param-row"
                key={entry.address}
                onClick={() => load(entry)}
                title="Load this address and its current arguments"
              >
                <span className="mono">{entry.address}</span>
                <span className="param-value mono">
                  {formatArgs(entry.args) || '—'}
                </span>
              </button>
            ))}
            {entries.length === 0 ? (
              <p className="empty-state">No matching parameters.</p>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}

function formatArgs(args: ParamArg[]): string {
  return args
    .map((arg) => {
      if (arg.type === 's') return `"${String(arg.value)}"`
      return `${arg.value}${arg.type}`
    })
    .join(' ')
}

function formatTime(at: number): string {
  const date = new Date(at)
  return `${date.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}.${String(date.getMilliseconds()).padStart(3, '0')}`
}
