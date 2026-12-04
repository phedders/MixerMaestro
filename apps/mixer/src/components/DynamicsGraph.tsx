import { useRef, useState } from 'react'
import { formatDb } from '../../../../packages/core/level.ts'

interface DynamicsGraphProps {
  kind: 'gate' | 'compressor'
  threshold: number
  range: number
  ratioIndex: number
  ratios: number[]
  disabled: boolean
  onChange(patch: {
    threshold?: number
    range?: number
    ratioIndex?: number
  }): void
}

const WIDTH = 520
const HEIGHT = 280
const LEFT = 38
const RIGHT = 12
const TOP = 14
const BOTTOM = 28
const PLOT_W = WIDTH - LEFT - RIGHT
const PLOT_H = HEIGHT - TOP - BOTTOM

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function DynamicsGraph({
  kind,
  threshold,
  range,
  ratioIndex,
  ratios,
  disabled,
  onChange,
}: DynamicsGraphProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [dragging, setDragging] = useState<
    'threshold' | 'range' | 'ratio' | null
  >(null)
  const minimum = kind === 'gate' ? -80 : -60
  const maximum = 0
  const ratio = ratios[ratioIndex] ?? 1
  const color = kind === 'gate' ? '#f2b544' : '#57c7d4'

  const xFor = (db: number) =>
    LEFT + ((clamp(db, minimum, maximum) - minimum) / (maximum - minimum)) * PLOT_W
  const dbForX = (x: number) =>
    minimum + (clamp((x - LEFT) / PLOT_W, 0, 1) * (maximum - minimum))
  const yFor = (db: number) =>
    TOP + ((maximum - clamp(db, minimum, maximum)) / (maximum - minimum)) * PLOT_H
  const dbForY = (y: number) =>
    maximum - (clamp((y - TOP) / PLOT_H, 0, 1) * (maximum - minimum))

  const pointFor = (event: React.PointerEvent<SVGElement>) => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH
    const y = ((event.clientY - rect.top) / rect.height) * HEIGHT
    return { x, y, dbX: dbForX(x), dbY: dbForY(y) }
  }

  const move = (
    event: React.PointerEvent<SVGElement>,
    handle: 'threshold' | 'range' | 'ratio',
  ) => {
    if (disabled || dragging !== handle) return
    const point = pointFor(event)
    if (!point) return
    if (handle === 'threshold') {
      onChange({ threshold: calculateThreshold(kind, point.dbX) })
      return
    }
    if (handle === 'range') {
      onChange({ range: clamp(threshold - point.dbY, 3, 60) })
      return
    }
    const target = point.dbY
    const available = maximum - threshold
    const desired = available / Math.max(0.25, target - threshold)
    let nextIndex = 0
    let best = Infinity
    ratios.forEach((candidate, index) => {
      const distance = Math.abs(Math.log(candidate / desired))
      if (distance < best) {
        best = distance
        nextIndex = index
      }
    })
    onChange({ ratioIndex: nextIndex })
  }

  const curve: string[] = []
  for (let index = 0; index <= 160; index += 1) {
    const input = minimum + (index / 160) * (maximum - minimum)
    const output =
      input <= threshold
        ? kind === 'gate'
          ? Math.max(minimum, input - range)
          : input
        : kind === 'gate'
          ? input
          : threshold + (input - threshold) / Math.max(1, ratio)
    curve.push(
      `${index === 0 ? 'M' : 'L'} ${xFor(input).toFixed(2)} ${yFor(output).toFixed(2)}`,
    )
  }

  const thresholdPoint = { x: xFor(threshold), y: yFor(threshold) }
  const rangePoint = {
    x: xFor(threshold),
    y: yFor(Math.max(minimum, threshold - range)),
  }
  const ratioPoint = {
    x: xFor(maximum),
    y: yFor(
      kind === 'gate'
        ? maximum
        : threshold + (maximum - threshold) / Math.max(1, ratio),
    ),
  }

  const ticks = kind === 'gate'
    ? [-80, -60, -40, -20, 0]
    : [-60, -45, -30, -15, 0]

  return (
    <div className={`dyn-graph-wrap dyn-graph-${kind}`}>
      <svg
        ref={svgRef}
        className="dyn-graph"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${kind === 'gate' ? 'Gate' : 'Compressor'} transfer curve`}
      >
        <rect
          x={LEFT}
          y={TOP}
          width={PLOT_W}
          height={PLOT_H}
          rx={6}
          fill="#0b1012"
        />

        {ticks.map((tick) => (
          <g key={`x-${tick}`}>
            <line
              x1={xFor(tick)}
              y1={TOP}
              x2={xFor(tick)}
              y2={TOP + PLOT_H}
              stroke="#253036"
              strokeWidth="1"
            />
            <text
              x={xFor(tick)}
              y={TOP + PLOT_H + 16}
              textAnchor="middle"
              fill="#69777d"
              fontFamily="ui-monospace, monospace"
              fontSize="9"
            >
              {tick}
            </text>
          </g>
        ))}

        {ticks.map((tick) => (
          <g key={`y-${tick}`}>
            <line
              x1={LEFT}
              y1={yFor(tick)}
              x2={LEFT + PLOT_W}
              y2={yFor(tick)}
              stroke={tick === 0 ? '#45575f' : '#253036'}
              strokeWidth={tick === 0 ? 1.3 : 1}
            />
            <text
              x={LEFT - 8}
              y={yFor(tick) + 3}
              textAnchor="end"
              fill="#69777d"
              fontFamily="ui-monospace, monospace"
              fontSize="9"
            >
              {tick > 0 ? `+${tick}` : tick}
            </text>
          </g>
        ))}

        <line
          x1={xFor(minimum)}
          y1={yFor(minimum)}
          x2={xFor(maximum)}
          y2={yFor(maximum)}
          stroke="#45575f"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        <path
          d={`${curve.join(' ')} L ${xFor(maximum)} ${yFor(minimum)} L ${xFor(minimum)} ${yFor(minimum)} Z`}
          fill={color}
          fillOpacity="0.08"
        />
        <path
          d={curve.join(' ')}
          fill="none"
          stroke={color}
          strokeWidth="2.2"
        />

        <line
          x1={thresholdPoint.x}
          y1={TOP}
          x2={thresholdPoint.x}
          y2={TOP + PLOT_H}
          stroke={color}
          strokeOpacity="0.4"
          strokeDasharray="3 4"
        />

        {kind === 'gate' ? (
          <line
            x1={rangePoint.x}
            y1={thresholdPoint.y}
            x2={rangePoint.x}
            y2={rangePoint.y}
            stroke={color}
            strokeOpacity="0.55"
            strokeWidth="3"
          />
        ) : null}

        <g
          className="dyn-handle"
          opacity={disabled ? 0.55 : 1}
          onPointerDown={(event) => {
            if (disabled) return
            event.stopPropagation()
            event.currentTarget.setPointerCapture(event.pointerId)
            setDragging('threshold')
          }}
          onPointerMove={(event) => move(event, 'threshold')}
          onPointerUp={(event) => {
            if (dragging === 'threshold') {
              event.currentTarget.releasePointerCapture(event.pointerId)
              setDragging(null)
            }
          }}
        >
          <circle
            cx={thresholdPoint.x}
            cy={thresholdPoint.y}
            r="9"
            fill={color}
            stroke="#0c1112"
            strokeWidth="2"
            style={{ cursor: disabled ? 'default' : 'grab' }}
          />
          <text
            x={thresholdPoint.x}
            y={thresholdPoint.y + 3}
            textAnchor="middle"
            fill="#081012"
            fontFamily="ui-monospace, monospace"
            fontSize="8"
            fontWeight="700"
            pointerEvents="none"
          >
            T
          </text>
          <text
            x={thresholdPoint.x + 12}
            y={thresholdPoint.y - 10}
            fill={color}
            fontFamily="ui-monospace, monospace"
            fontSize="9"
            pointerEvents="none"
          >
            {formatDb(threshold)} dB
          </text>
        </g>

        {kind === 'gate' ? (
          <g
            className="dyn-handle"
            opacity={disabled ? 0.55 : 1}
            onPointerDown={(event) => {
              if (disabled) return
              event.stopPropagation()
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragging('range')
            }}
            onPointerMove={(event) => move(event, 'range')}
            onPointerUp={(event) => {
              if (dragging === 'range') {
                event.currentTarget.releasePointerCapture(event.pointerId)
                setDragging(null)
              }
            }}
          >
            <circle
              cx={rangePoint.x}
              cy={rangePoint.y}
              r="7"
              fill="#f06c9b"
              stroke="#0c1112"
              strokeWidth="2"
              style={{ cursor: disabled ? 'default' : 'ns-resize' }}
            />
            <text
              x={rangePoint.x + 12}
              y={rangePoint.y + 3}
              fill="#f4a3bd"
              fontFamily="ui-monospace, monospace"
              fontSize="9"
              pointerEvents="none"
            >
              {formatDb(-range)} dB
            </text>
          </g>
        ) : (
          <g
            className="dyn-handle"
            opacity={disabled ? 0.55 : 1}
            onPointerDown={(event) => {
              if (disabled) return
              event.stopPropagation()
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragging('ratio')
            }}
            onPointerMove={(event) => move(event, 'ratio')}
            onPointerUp={(event) => {
              if (dragging === 'ratio') {
                event.currentTarget.releasePointerCapture(event.pointerId)
                setDragging(null)
              }
            }}
          >
            <circle
              cx={ratioPoint.x}
              cy={ratioPoint.y}
              r="7"
              fill="#b08cf0"
              stroke="#0c1112"
              strokeWidth="2"
              style={{ cursor: disabled ? 'default' : 'ns-resize' }}
            />
            <text
              x={ratioPoint.x - 8}
              y={ratioPoint.y - 9}
              textAnchor="end"
              fill="#c7a9f7"
              fontFamily="ui-monospace, monospace"
              fontSize="9"
              pointerEvents="none"
            >
              {ratio.toFixed(1)}:1
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}

function calculateThreshold(kind: 'gate' | 'compressor', value: number): number {
  return kind === 'gate'
    ? clamp(value, -80, 0)
    : clamp(value, -60, 0)
}
