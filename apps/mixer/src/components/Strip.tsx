import { useRef } from 'react'
import { pad2, stripColor } from '../params.ts'
import { dbToLevel, formatDb, levelToDb } from '../../../../packages/core/level.ts'
import { Meter } from './Meter.tsx'
import { FlowsButton } from '../flows/FlowsContext.tsx'

interface StripProps {
  id: number
  label: string
  name: string
  colorIndex: number
  fader: number
  on: boolean
  meter: number
  disabled: boolean
  onFader(value: number): void
  onToggle(): void
  onOpen?(): void
  onEq?(): void
  eqTitle?: string
  onSpill?(): void
  spillTitle?: string
  flowsId?: string
  flowsLabel?: string
  compact?: boolean
}

export function Strip({
  id,
  label,
  name,
  colorIndex,
  fader,
  on,
  meter,
  disabled,
  onFader,
  onToggle,
  onOpen,
  onEq,
  eqTitle,
  onSpill,
  spillTitle,
  flowsId,
  flowsLabel,
  compact = false,
}: StripProps) {
  const db = levelToDb(fader)
  const color = stripColor(colorIndex)

  return (
    <article
      className={`strip${compact ? ' strip-compact' : ''}${on ? '' : ' strip-muted'}`}
      style={{ ['--strip-color' as string]: color }}
    >
      <div className="strip-top">
        <div className="strip-top-row">
          <span className="strip-number">{label || pad2(id)}</span>
          <div className="strip-tools">
            {onSpill ? (
              <button
                type="button"
                className="strip-icon strip-spill"
                title={spillTitle ?? 'Spill related strips'}
                aria-label={spillTitle ?? 'Spill related strips'}
                onClick={onSpill}
              >
                <SpillIcon />
              </button>
            ) : null}
            {flowsId ? (
              <FlowsButton
                nodeId={flowsId}
                label={flowsLabel ?? name}
                className="strip-flows"
                title={`Open ${name} signal flow via Proxy`}
              />
            ) : null}
            {onEq ? (
              <button
                type="button"
                className="strip-icon strip-eq"
                title={eqTitle ?? `Open ${name} EQ`}
                aria-label={eqTitle ?? `Open ${name} EQ`}
                onClick={onEq}
              >
                <EqIcon />
              </button>
            ) : null}
            {onOpen ? (
              <button
                type="button"
                className="strip-icon"
                title={`Open ${name} configuration`}
                aria-label={`Open ${name} configuration`}
                onClick={onOpen}
              >
                <ConfigIcon />
              </button>
            ) : null}
          </div>
        </div>
        <div className="strip-name-row">
          {onOpen ? (
            <button
              type="button"
              className="strip-name"
              title={`Open ${name}`}
              onClick={onOpen}
            >
              {name}
            </button>
          ) : (
            <span className="strip-name strip-name-static" title={name}>
              {name}
            </span>
          )}
        </div>
      </div>

      <div className="strip-controls">
        <Meter level={meter} muted={!on} tall />
        <VerticalFader
          value={fader}
          disabled={disabled}
          label={`${name} fader`}
          onChange={onFader}
        />
      </div>

      <div className="strip-db" title={formatDb(db)}>
        {formatDb(db, 1)}
      </div>

      <button
        type="button"
        className={`mute-button${on ? ' is-on' : ''}`}
        disabled={disabled}
        onClick={onToggle}
        aria-label={`${name} ${on ? 'mute' : 'unmute'}`}
        title={on ? 'Mute' : 'Unmute'}
      >
        {on ? 'ON' : 'MUTE'}
      </button>
    </article>
  )
}

function EqIcon() {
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
      <path d="M3 16c4 0 5-10 9-10s4 8 9 8" />
      <circle cx="8" cy="10" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="13" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  )
}

function SpillIcon() {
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
      <path d="M4 12h5" />
      <path d="M9 12l5-5h5M9 12l5 5h5M9 12h10" />
    </svg>
  )
}

function ConfigIcon() {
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
      <path d="M5 4v16M12 4v16M19 4v16" />
      <circle cx="5" cy="9" r="2" />
      <circle cx="12" cy="15" r="2" />
      <circle cx="19" cy="7" r="2" />
    </svg>
  )
}

const UNITY_LEVEL = dbToLevel(0)

function VerticalFader({
  value,
  disabled,
  label,
  onChange,
}: {
  value: number
  disabled: boolean
  label: string
  onChange(value: number): void
}) {
  const track = useRef<HTMLDivElement | null>(null)

  const setFromPointer = (clientY: number) => {
    const node = track.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    const ratio = 1 - (clientY - rect.top) / rect.height
    const next = Math.max(0, Math.min(1, Math.round(ratio * 1000) / 1000))
    onChange(next)
  }

  return (
    <div
      ref={track}
      className={`vfader${disabled ? ' is-disabled' : ''}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={value}
      aria-valuetext={`${Math.round(value * 100)} percent`}
      onPointerDown={(event) => {
        if (disabled) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setFromPointer(event.clientY)
      }}
      onPointerMove={(event) => {
        if (disabled || event.buttons !== 1) return
        setFromPointer(event.clientY)
      }}
      onDoubleClick={() => {
        if (!disabled) onChange(0.75)
      }}
      onKeyDown={(event) => {
        if (disabled) return
        const step = event.shiftKey ? 0.05 : 0.01
        if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
          event.preventDefault()
          onChange(Math.min(1, value + step))
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
          event.preventDefault()
          onChange(Math.max(0, value - step))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onChange(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          onChange(1)
        }
      }}
    >
      <span className="vfader-rail" />
      <span
        className="vfader-unity"
        style={{ bottom: `${UNITY_LEVEL * 100}%` }}
        title="0 dB"
        aria-hidden="true"
      />
      <span
        className="vfader-fill"
        style={{ bottom: '0%', height: `${value * 100}%` }}
      />
      <span
        className="vfader-thumb"
        style={{
          bottom: `clamp(0px, calc(${value * 100}% - 6px), calc(100% - 12px))`,
        }}
      />
    </div>
  )
}
