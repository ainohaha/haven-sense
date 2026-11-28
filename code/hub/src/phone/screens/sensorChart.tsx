import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { timeOf } from '../../kiosk/ui'
import { BAND_COLOR, BAND_LABEL, BAND_TEXT, bandOf, C, type Band, type Thresholds } from '../../kiosk/screens/sensorMeta'

// The phone's sensor chart (Figma "Chart" in 29:2865, 353 x 390, and 71:3911, landscape).
// Same reading as the hub's chart (sensorChart.tsx in kiosk): bands per level, dashed
// threshold lines, the line coloured by band, offline gaps shaded, a dot on the live reading.
// It fills its container's width; the y axis sits on the right, the time axis below.
// Drag across it (finger or mouse): a line and a label with the time and value follow.

/** How the numbers read: the real units, or the design's % LEL under ?demo */
export type ChartScale = {
  thresholds: Thresholds
  axis: { lo: number; hi: number; step: number; ticks: number[] }
  tick: (v: number) => string // y axis label: "25%", "1.5×"
  line: (band: Band, v: number) => string // threshold label: "Danger 20%"
  value: (v: number) => string // tooltip number
  unit: string
}

/** Geometry of the two layouts in the design */
export type ChartLayout = {
  top: number // plot top
  bottomGap: number // plot bottom, from the chart's bottom edge
  rightGap: number // y axis column
  yLabelX: number // y labels start this far right of the plot
  yLabelDy: number // y label top, relative to its value's line
  xLabelGap: number // time labels start this far below the plot
  ticks1h: number // labels across a 1 hour range (since-anchored, like the design)
}

export const PORTRAIT: ChartLayout = { top: 10.8, bottomGap: 40.3, rightGap: 35, yLabelX: 8, yLabelDy: -9.5, xLabelGap: 24.3, ticks1h: 3 }
export const LANDSCAPE: ChartLayout = { top: 8, bottomGap: 41, rightGap: 40, yLabelX: 10, yLabelDy: -7, xLabelGap: 14, ticks1h: 6 }

type Props = {
  scale: ChartScale
  layout: ChartLayout
  points: [number, number | null][]
  gaps: [number, number][]
  since: number
  until: number
  hours: number
  live: number | null // live reading: the line's last point and the dot
  stale?: boolean // a new range is loading: the old frame, dimmed
  label: string // for screen readers
  className?: string
  touch?: 'pan-y' | 'none' // portrait page scrolls vertically; full screen does not
  rotated?: boolean // drawn turned 90 degrees clockwise: the time axis runs down the screen
}

const hm = (t: number) => {
  const d = new Date(t * 1000)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`
}
const hAmPm = (t: number) => {
  const d = new Date(t * 1000)
  return `${d.getHours() % 12 || 12} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

/** Time labels. 1 hour: evenly from the start, like the design. Longer: on round hours or days. */
function timeTicks(since: number, until: number, hours: number, wide: boolean, n1h: number) {
  const out: { t: number; label: string }[] = []
  if (hours <= 1) {
    const step = (until - since) / n1h
    for (let i = 0; i < n1h; i++) out.push({ t: since + i * step, label: hm(since + i * step) })
    return out
  }
  const d = new Date(since * 1000)
  if (hours <= 24) {
    const every = hours <= 6 ? (wide ? 1 : 2) : wide ? 3 : 6
    d.setMinutes(0, 0, 0)
    for (; d.getTime() / 1000 <= until; d.setHours(d.getHours() + 1)) {
      if (d.getHours() % every || d.getTime() / 1000 < since) continue
      out.push({ t: d.getTime() / 1000, label: hAmPm(d.getTime() / 1000) })
    }
    return out
  }
  d.setHours(0, 0, 0, 0)
  for (; d.getTime() / 1000 <= until; d.setDate(d.getDate() + 1)) {
    if (d.getTime() / 1000 < since) continue
    out.push({ t: d.getTime() / 1000, label: d.toLocaleDateString('en-US', { weekday: 'short' }) })
  }
  return out
}

/** Width and height of an element, kept current */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

export function PhoneChart({ scale, layout: L, points, gaps, since, until, hours, live, stale, label, className = '', touch = 'pan-y', rotated = false }: Props) {
  const gid = useId().replace(/:/g, '')
  const [box, { w: CW, h: CH }] = useSize<HTMLDivElement>()
  const W = Math.max(1, CW - L.rightGap)
  const TOP = L.top
  const BOTTOM = Math.max(TOP + 1, CH - L.bottomGap)
  const H = BOTTOM - TOP
  const span = Math.max(1, until - since)
  const x = (t: number) => ((t - since) / span) * W
  const thr = scale.thresholds
  const ax = scale.axis

  // the series, with the live reading as its last point when the series is current
  const series = useMemo(() => {
    const pts = points.slice()
    const width = span / Math.max(1, points.length)
    const last = [...pts].reverse().find((p) => p[1] != null)
    if (live != null && last && until - last[0] <= width * 3 && last[0] < until) pts.push([until, live])
    return pts
  }, [points, live, until, span])

  const y = (v: number) => BOTTOM - ((Math.min(Math.max(v, ax.lo), ax.hi) - ax.lo) / (ax.hi - ax.lo)) * H
  const yT = (v: number) => BOTTOM - ((v - ax.lo) / (ax.hi - ax.lo)) * H

  // path: a new segment after every missing reading
  let d = ''
  let pen = false
  for (const [t, v] of series) {
    if (v == null) {
      pen = false
      continue
    }
    d += `${pen ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`
    pen = true
  }
  d = d.replace(/M([\d.-]+) ([\d.-]+)(?=M|$)/g, 'M$1 $2h0.01') // a lone reading still shows

  // hard colour steps at the thresholds
  const off = (v: number) => Math.min(1, Math.max(0, (yT(v) - TOP) / H))
  const stops: [number, string][] = [
    [0, C.danger], [off(thr.danger), C.danger], [off(thr.danger), C.elevated], [off(thr.elevated), C.elevated],
    [off(thr.elevated), C.fair], [off(thr.fair), C.fair], [off(thr.fair), C.clear], [1, C.clear],
  ]

  const zones: { band: Band; from: number; to: number; opacity: number }[] = [
    { band: 'clear', from: ax.lo, to: thr.fair, opacity: 0.06 },
    { band: 'fair', from: thr.fair, to: thr.elevated, opacity: 0.04 },
    { band: 'elevated', from: thr.elevated, to: thr.danger, opacity: 0.04 },
    { band: 'danger', from: thr.danger, to: ax.hi, opacity: 0.04 },
  ]
  const lines = (['danger', 'elevated', 'fair'] as const)
    .map((b) => ({ band: b as Band, v: thr[b], label: scale.line(b, thr[b]) }))
    .filter((l) => l.v > ax.lo && l.v < ax.hi)
  // a label sits 17 px above its line: drop it where it would overlap the line above, or (the
  // design's Fair line near the floor) the bottom of the plot
  const shown = lines.filter((l, i) => (i === 0 || yT(l.v) - yT(lines[i - 1].v) >= 17) && BOTTOM - yT(l.v) >= 20)

  const wide = W > 500
  const NOW_W = 26
  const ticks = timeTicks(since, until, hours, wide, L.ticks1h)
    .map((tk) => {
      const cx = x(tk.t)
      const tw = tk.label.length * 6.2
      const left = cx - tw / 2 < 0 ? 0 : cx - tw / 2
      return { ...tk, left, right: left + tw }
    })
    .filter((tk, i, all) => tk.right <= W - NOW_W - 6 && (i === 0 || tk.left >= all[i - 1].right + 6))

  const lastV = [...series].reverse().find((p) => p[1] != null)
  const endBand = lastV ? bandOf(lastV[1] as number, thr) : null

  // ---- drag to read
  const [tip, setTip] = useState<number | null>(null) // index into series
  const nearest = (t: number) => {
    let best = -1
    let bd = Infinity
    series.forEach(([pt, v], i) => {
      if (v == null) return
      const dd = Math.abs(pt - t)
      if (dd < bd) {
        bd = dd
        best = i
      }
    })
    return best < 0 ? null : best
  }
  useEffect(() => setTip(null), [hours, label])
  useEffect(() => {
    if (tip == null) return
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setTip(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [tip, box])
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = Math.min(W, Math.max(0, rotated ? e.clientY - r.top : e.clientX - r.left))
    setTip(nearest(since + (px / W) * span))
  }
  const tp = tip != null ? series[tip] : null
  const tpBand = tp && tp[1] != null ? bandOf(tp[1], thr) : null
  const tipLeft = tp ? Math.min(W - 58, Math.max(58, x(tp[0]))) : 0

  return (
    <div ref={box} className={`relative w-full transition-opacity ${stale ? 'opacity-50' : ''} ${className}`}>
      {CW > 0 && CH > 0 && (
        <>
          <svg width={CW} height={CH} className="absolute inset-0 overflow-visible" aria-hidden>
            <defs>
              <linearGradient id={`band${gid}`} gradientUnits="userSpaceOnUse" x1="0" y1={TOP} x2="0" y2={BOTTOM}>
                {stops.map(([o, c], i) => (
                  <stop key={i} offset={o} stopColor={c} />
                ))}
              </linearGradient>
            </defs>
            {zones.map((z) => {
              const a = Math.max(z.from, ax.lo)
              const b = Math.min(z.to, ax.hi)
              if (b <= a) return null
              return <rect key={z.band} x={0} width={W} y={yT(b)} height={yT(a) - yT(b)} fill={BAND_COLOR[z.band]} opacity={z.opacity} />
            })}
            {gaps.map(([a, b], i) => {
              const x0 = Math.max(0, x(a))
              const x1 = Math.min(W, x(b))
              if (x1 - x0 < 1) return null
              return (
                <g key={i}>
                  <rect x={x0} width={x1 - x0} y={TOP} height={H} fill={C.faint} opacity={0.12} />
                  {[x0, x1].map((gx, j) =>
                    gx > 0.5 && gx < W - 0.5 ? <line key={j} x1={gx} x2={gx} y1={TOP} y2={BOTTOM} stroke={C.faint} strokeDasharray="3 4" /> : null,
                  )}
                </g>
              )
            })}
            {lines.map((l) => (
              <line
                key={l.band}
                x1={0.6}
                x2={W - 0.6}
                y1={yT(l.v)}
                y2={yT(l.v)}
                stroke={BAND_COLOR[l.band]}
                strokeWidth={1.2}
                strokeLinecap="round"
                strokeDasharray="2.01 5.03"
              />
            ))}
            {d && <path d={d} fill="none" stroke={`url(#band${gid})`} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />}
            {tp && tp[1] != null && tpBand && (
              <g>
                <rect x={x(tp[0]) - 0.75} y={TOP} width={1.5} height={H} fill="var(--color-ink)" opacity={0.5} />
                <circle cx={x(tp[0])} cy={y(tp[1])} r={12} fill={BAND_COLOR[tpBand]} opacity={0.16} />
                <circle cx={x(tp[0])} cy={y(tp[1])} r={4.5} fill="#fff" stroke={BAND_COLOR[tpBand]} strokeWidth={3} />
              </g>
            )}
            {lastV && endBand && live != null && (
              <circle cx={x(lastV[0])} cy={y(lastV[1] as number)} r={wide ? 4.5 : 4} fill={BAND_COLOR[endBand]} stroke="#fff" strokeWidth={2} />
            )}
          </svg>

          {shown.map((l) => (
            <p
              key={l.band}
              className="absolute left-[6px] text-[11px] leading-[14px] font-semibold whitespace-nowrap"
              style={{ top: yT(l.v) - 17, color: BAND_TEXT[l.band] }}
            >
              {l.label}
            </p>
          ))}
          {ax.ticks.map((v) => (
            <p key={v} className="absolute text-[11px] leading-[14px] whitespace-nowrap" style={{ left: W + L.yLabelX, top: yT(v) + L.yLabelDy, color: C.faint }}>
              {scale.tick(v)}
            </p>
          ))}
          {ticks.map((tk) => (
            <p key={tk.t} className="absolute text-[11px] leading-[14px] whitespace-nowrap" style={{ left: tk.left, top: BOTTOM + L.xLabelGap, color: C.faint }}>
              {tk.label}
            </p>
          ))}
          <p className="absolute text-right text-[11px] leading-[14px]" style={{ left: W - 40, width: 40, top: BOTTOM + L.xLabelGap, color: C.faint }}>
            Now
          </p>
          {gaps.map(([a, b], i) => {
            const x0 = Math.max(0, x(a))
            const x1 = Math.min(W, x(b))
            const w = x1 - x0
            if (w < 80) return null
            const open = b >= until - 1
            const fromStart = a <= since + 1
            return (
              <div
                key={i}
                className="absolute flex -translate-x-1/2 flex-col items-center gap-[2px] text-center whitespace-nowrap text-muted"
                style={{ left: (x0 + x1) / 2, top: TOP + H * 0.4 }}
              >
                <p className="text-[13px] leading-[18px] font-semibold">No readings</p>
                {w >= 170 && (
                  <p className="text-[12px] leading-4">
                    {fromStart ? (open ? 'Nothing recorded in this range' : `Until ${timeOf(b)}`) : open ? `Bird offline since ${timeOf(a)}` : `Offline ${timeOf(a)} to ${timeOf(b)}`}
                  </p>
                )}
              </div>
            )
          })}

          {/* drag layer over the plot */}
          <div
            className="absolute top-0 left-0"
            style={{ width: W, height: CH, touchAction: touch }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              pick(e)
            }}
            onPointerMove={(e) => (e.buttons || e.pointerType === 'touch') && e.currentTarget.hasPointerCapture(e.pointerId) && pick(e)}
            role="img"
            aria-label={label}
          />

          {tp && tp[1] != null && tpBand && (
            <div
              className="pointer-events-none absolute flex -translate-x-1/2 flex-col gap-[2px] rounded-[12px] bg-ink px-3 py-2 text-white shadow-lift"
              style={{ left: tipLeft, top: TOP + 4 }}
            >
              <div className="flex items-center gap-2">
                <span className="text-[11.5px] leading-4 whitespace-nowrap opacity-70">
                  {hours > 24 ? `${new Date(tp[0] * 1000).toLocaleDateString('en-US', { weekday: 'short' })} ${timeOf(tp[0])}` : timeOf(tp[0])}
                </span>
                <span className="size-2 rounded-full" style={{ background: BAND_COLOR[tpBand] }} />
                <span className="text-[11.5px] leading-4 whitespace-nowrap opacity-70">{BAND_LABEL[tpBand]}</span>
              </div>
              <div className="flex items-baseline gap-1 whitespace-nowrap">
                <span className="text-[18px] leading-6 font-semibold">{scale.value(tp[1])}</span>
                <span className="text-[11px] leading-[14px] opacity-70">{scale.unit}</span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
