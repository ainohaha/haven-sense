import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { timeOf } from '../ui'
import { BAND_COLOR, BAND_TEXT, bandOf, C, fmt, fmtTick, meta, thresholdText, yAxis, type Band, type Thresholds } from './sensorMeta'

// The live chart of one sensor (Figma "Chart" in 6:339, 6:454, 22:1406, 22:1519): 632 x 412,
// plot 580 x 376 with the y axis on the right and the time axis below, ending "Now".
// Background bands per level, dashed threshold lines, the line coloured by band, offline gaps
// shaded, and a tap (or drag) tooltip that snaps to the nearest reading.

const W = 580 // plot width
const TOP = 8
const BOTTOM = 384
const H = BOTTOM - TOP

type Props = {
  metric: string
  points: [number, number | null][]
  gaps: [number, number][]
  thresholds: Thresholds
  since: number
  until: number
  hours: number
  live: number | null // live reading, drawn as the line's last point
  tipAt?: number | null // start with the tooltip on this time (?demo, frame 6:339)
  stale?: boolean // a new range is loading: keep the old frame, dimmed
}

function timeTicks(since: number, until: number, hours: number) {
  const out: { t: number; label: string }[] = []
  const d = new Date(since * 1000)
  if (hours <= 1) {
    d.setSeconds(0, 0)
    d.setMinutes(Math.floor(d.getMinutes() / 10) * 10)
    for (; d.getTime() / 1000 <= until; d.setMinutes(d.getMinutes() + 10))
      out.push({ t: d.getTime() / 1000, label: `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}` })
  } else if (hours <= 24) {
    const step = hours <= 6 ? 1 : 4
    d.setMinutes(0, 0, 0)
    for (; d.getTime() / 1000 <= until; d.setHours(d.getHours() + 1)) {
      if (d.getHours() % step) continue
      out.push({ t: d.getTime() / 1000, label: `${d.getHours() % 12 || 12} ${d.getHours() < 12 ? 'AM' : 'PM'}` })
    }
  } else {
    d.setHours(0, 0, 0, 0)
    for (; d.getTime() / 1000 <= until; d.setDate(d.getDate() + 1))
      out.push({ t: d.getTime() / 1000, label: d.toLocaleDateString('en-US', { weekday: 'short' }) })
  }
  return out
}

export function SensorChart({ metric, points, gaps, thresholds: thr, since, until, hours, live, tipAt, stale }: Props) {
  const gid = useId().replace(/:/g, '')
  const m = meta(metric)
  const span = Math.max(1, until - since)
  const x = (t: number) => ((t - since) / span) * W

  // the series, with the live reading as its last point when the series is current
  const series = useMemo(() => {
    const pts = points.slice()
    const width = span / Math.max(1, points.length)
    const last = [...pts].reverse().find((p) => p[1] != null)
    if (live != null && last && until - last[0] <= width * 3) pts.push([until, live])
    return pts
  }, [points, live, until, span])

  const values = series.flatMap((p) => (p[1] == null ? [] : [p[1]]))
  const ax = yAxis(metric, thr, values)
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
  // a lone reading still shows (round cap on a zero-length line)
  d = d.replace(/M([\d.-]+) ([\d.-]+)(?=M|$)/g, 'M$1 $2h0.01')

  // hard colour steps at the thresholds (the design's "colour steps at thresholds")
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
    .map((b) => ({ band: b as Band, v: thr[b], label: `${b[0].toUpperCase()}${b.slice(1)} ${thresholdText(thr[b], metric)}` }))
    .filter((l) => l.v > ax.lo && l.v < ax.hi)
  // labels sit above their line; drop one that would overlap the line above it
  const shown = lines.filter((l, i) => i === 0 || yT(l.v) - yT(lines[i - 1].v) >= 17)

  const ticks = timeTicks(since, until, hours).filter((tk) => x(tk.t) >= -12 && x(tk.t) <= W - 48)

  const lastV = [...series].reverse().find((p) => p[1] != null)
  const endBand = lastV ? bandOf(lastV[1] as number, thr) : null
  const endX = lastV ? x(lastV[0]) : 0

  // ---- tap tooltip
  const [tip, setTip] = useState<number | null>(null) // index into series
  const box = useRef<HTMLDivElement>(null)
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
  useEffect(() => {
    setTip(tipAt != null ? nearest(tipAt) : null)
    // a new range or room starts without a tooltip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hours, metric, tipAt])
  useEffect(() => {
    if (tip == null) return
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setTip(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [tip])
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    setTip(nearest(since + (px / W) * span))
  }
  const tp = tip != null ? series[tip] : null
  const tpBand = tp && tp[1] != null ? bandOf(tp[1], thr) : null

  return (
    <div ref={box} className={`relative h-[412px] w-[632px] shrink-0 transition-opacity ${stale ? 'opacity-50' : ''}`}>
      <svg width={632} height={412} className="absolute inset-0 overflow-visible" aria-hidden>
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
              <rect x={x0} width={x1 - x0} y={TOP} height={H} fill={C.faint} opacity={0.1} />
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
            strokeDasharray="1 5.97"
            opacity={0.8}
          />
        ))}
        <rect x={0} y={BOTTOM} width={W} height={1} fill={C.hairline} />
        {d && <path d={d} fill="none" stroke={`url(#band${gid})`} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />}
        {tp && tp[1] != null && tpBand && (
          <g>
            <rect x={x(tp[0]) - 0.75} y={TOP} width={1.5} height={H} fill="var(--color-ink)" opacity={0.55} />
            <circle cx={x(tp[0])} cy={BOTTOM + 2} r={17} fill="var(--color-ink)" opacity={0.08} />
            <circle cx={x(tp[0])} cy={BOTTOM + 2} r={9} fill="var(--color-ink)" opacity={0.14} />
            <circle cx={x(tp[0])} cy={y(tp[1])} r={12} fill={BAND_COLOR[tpBand]} opacity={0.16} />
            <circle cx={x(tp[0])} cy={y(tp[1])} r={4.5} fill="#fff" stroke={BAND_COLOR[tpBand]} strokeWidth={3} />
          </g>
        )}
        {lastV && endBand && (lastV[0] >= until - span / 60 || live != null) && (
          <circle cx={endX} cy={y(lastV[1] as number)} r={4.5} fill={BAND_COLOR[endBand]} stroke="#fff" strokeWidth={2} />
        )}
      </svg>

      {shown.map((l) => (
        <p
          key={l.band}
          className="absolute left-2 text-[11px] leading-[14px] font-semibold whitespace-nowrap"
          style={{ top: yT(l.v) - 17, color: l.band === 'fair' ? C.fair : BAND_TEXT[l.band] }}
        >
          {l.label}
        </p>
      ))}
      {ax.ticks.map((v) => (
        <p key={v} className="absolute left-[592px] text-[11px] leading-[14px] whitespace-nowrap" style={{ top: yT(v) - 7, color: C.faint }}>
          {fmtTick(v, ax.step)}
          {metric === 'ch4_ratio' ? '×' : ''}
        </p>
      ))}
      {ticks.map((tk) => (
        <p key={tk.t} className="absolute top-[395px] w-12 text-center text-[11px] leading-[14px] whitespace-nowrap" style={{ left: x(tk.t) - 24, color: C.faint }}>
          {tk.label}
        </p>
      ))}
      <p className="absolute top-[395px] left-[532px] w-12 text-right text-[11px] leading-[14px]" style={{ color: C.faint }}>
        Now
      </p>
      {gaps.map(([a, b], i) => {
        const x0 = Math.max(0, x(a))
        const x1 = Math.min(W, x(b))
        const w = x1 - x0
        if (w < 90) return null
        const open = b >= until - 1 // the hub closes a gap that is still going at "until"
        const fromStart = a <= since + 1
        return (
          <div key={i} className="absolute top-[150px] flex -translate-x-1/2 flex-col items-center gap-[2px] whitespace-nowrap text-muted" style={{ left: (x0 + x1) / 2 }}>
            <p className="text-[14px] leading-[18px] font-semibold">No readings</p>
            {w >= 190 && <p className="text-[12.5px] leading-4">{fromStart ? (open ? 'Nothing recorded in this range' : `Until ${timeOf(b)}`) : open ? `Bird offline since ${timeOf(a)}` : `Bird offline ${timeOf(a)} – ${timeOf(b)}`}</p>}
          </div>
        )
      })}

      {/* touch layer over the plot: tap or drag to read a value */}
      <div
        className="absolute top-0 left-0 h-[412px] touch-none"
        style={{ width: W }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          pick(e)
        }}
        onPointerMove={(e) => e.buttons && pick(e)}
        role="img"
        aria-label={`${m.name} over the last ${hours} hours`}
      />

      {tp && tp[1] != null && tpBand && (
        <div
          className="pointer-events-none absolute top-4 flex -translate-x-1/2 flex-col gap-[2px] rounded-[12px] bg-ink px-[14px] py-[10px] text-white"
          style={{ left: Math.min(W - 50, Math.max(50, x(tp[0]))) }}
        >
          <div className="flex items-center gap-2">
            <span className="text-[11.5px] leading-4 whitespace-nowrap opacity-65">{hours > 24 ? `${new Date(tp[0] * 1000).toLocaleDateString('en-US', { weekday: 'short' })} ${timeOf(tp[0])}` : timeOf(tp[0])}</span>
            <span className="size-2 rounded-full" style={{ background: BAND_COLOR[tpBand] }} />
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <span className="text-[19px] leading-6 font-semibold">{fmt(tp[1], metric)}</span>
            <span className="text-[11px] leading-[14px] opacity-70">{m.unit}</span>
          </div>
        </div>
      )}
    </div>
  )
}
