import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Series } from '../../kiosk/api'
import { Icon, timeOf, useNow } from '../../kiosk/ui'
import {
  BAND_LABEL, BAND_TEXT, bandOf, bandOfLevel, C, FALLBACK_THRESHOLDS, fmt, fmtTick, meta, thresholdText, trendOf, yAxis, type Band, type Trend,
} from '../../kiosk/screens/sensorMeta'
import { fetchHistory, useLoad } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BackLink } from '../ui'
import { DESIGN_METHANE, demoRoom, isDesignMethane, LEL_AXIS, phoneDemoSeries } from './roomDemo'
import { LANDSCAPE, PhoneChart, PORTRAIT, type ChartScale } from './sensorChart'

// Sensor chart (Figma 29:2865, Methane): value, level and trend, time range, Full screen, the
// chart (drag to read earlier values). Full screen (71:3911) is the same chart in landscape:
// the phone is asked to go full screen and turn; where it refuses (iOS always does) the
// landscape layout is turned 90 degrees to fill the upright screen.

const RANGES = [
  { value: 1, label: '1 hour' },
  { value: 6, label: '6 hours' },
  { value: 24, label: '24 hours' },
  { value: 168, label: '7 days' },
]

// the chosen range survives going full screen and back
const lastRange = new Map<string, number>()

type Loaded = Series & { since?: number; until?: number; hours: number; at: number }

type OrientationLock = ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void }

function enterFullScreen() {
  try {
    const p = document.documentElement.requestFullscreen?.()
    p?.then(() => (screen.orientation as OrientationLock | undefined)?.lock?.('landscape')).catch(() => {})
  } catch {
    /* not offered: the layout turns itself */
  }
}

function leaveFullScreen() {
  try {
    ;(screen.orientation as OrientationLock | undefined)?.unlock?.()
  } catch {
    /* ignore */
  }
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
}

// ---------------------------------------------------------------- controls

/** Figma "Dropdown" (55:3017): every time range uses one. 38 px tall, 44 px to touch. */
function Dropdown<T extends string | number>({ value, options, onChange, align = 'left' }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const cur = options.find((o) => o.value === value)
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="relative flex h-[38px] items-center gap-[10px] rounded-[12px] bg-card pr-3 pl-4 text-[14px] leading-[18px] font-semibold whitespace-nowrap text-ink shadow-[0_1px_1px_#26302a0d,0_6px_9px_#26302a0f] before:absolute before:-inset-y-[3px] before:inset-x-0"
      >
        {cur?.label}
        <Icon name={open ? 'proom-chevron-up' : 'proom-chevron-down'} size={18} className="text-muted" />
      </button>
      {open && (
        <div role="listbox" className={`absolute top-[44px] z-30 flex min-w-[150px] flex-col gap-[2px] rounded-[12px] bg-card p-[6px] shadow-dialog ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {options.map((o) => {
            const on = o.value === value
            return (
              <button
                key={String(o.value)}
                role="option"
                aria-selected={on}
                onClick={() => {
                  onChange(o.value)
                  setOpen(false)
                }}
                className={`flex h-11 items-center justify-between gap-6 rounded-[8px] px-[10px] text-left text-[14px] leading-[18px] whitespace-nowrap text-ink ${on ? 'bg-[#f1f2ee] font-semibold' : ''}`}
              >
                {o.label}
                {on && <Icon name="check" size={14} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Small card button (Full screen, Exit full screen): 38 to 40 px tall, 44 px to touch */
function CardButton({ children, onClick, label, className = '' }: { children: ReactNode; onClick: () => void; label?: string; className?: string }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className={`relative flex items-center justify-center rounded-[12px] bg-card text-[14px] leading-[18px] font-semibold whitespace-nowrap text-ink shadow-lift before:absolute before:-inset-[3px] ${className}`}
    >
      {children}
    </button>
  )
}

/** The landscape layout, turned to fill an upright screen when the phone would not turn */
function LandscapeFrame({ children }: { children: (rotated: boolean) => ReactNode }) {
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight })
  useEffect(() => {
    const f = () => setVp({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', f)
    screen.orientation?.addEventListener?.('change', f)
    return () => {
      window.removeEventListener('resize', f)
      screen.orientation?.removeEventListener?.('change', f)
    }
  }, [])
  const rotated = vp.h > vp.w
  return (
    <div
      className="fixed top-0 left-0 z-40 overflow-hidden bg-bg"
      style={rotated ? { width: vp.h, height: vp.w, transform: `translateX(${vp.w}px) rotate(90deg)`, transformOrigin: 'top left' } : { width: vp.w, height: vp.h }}
    >
      {children(rotated)}
    </div>
  )
}

// ---------------------------------------------------------------- screen

export function Sensor(props: PhoneProps & { route: PhoneRoute }) {
  const { link, go, back, demo, route } = props
  const roomId = route.name === 'sensor' ? route.room : ''
  const metric = route.name === 'sensor' ? route.metric : 'co'
  const full = route.name === 'sensor' && !!route.full
  const live = link.rooms.find((r) => r.id === roomId)
  const room = demo ? demoRoom(live) : live
  const design = isDesignMethane(demo, roomId, metric)
  const m = meta(metric)
  const card = room?.metrics.find((x) => x.key === metric)
  const alerting = card?.level === 'attention' || card?.level === 'danger'
  const key = `${roomId}:${metric}`
  const [hours, setHoursState] = useState<number>(() => lastRange.get(key) ?? (demo || alerting ? 1 : 24))
  const setHours = (h: number) => {
    lastRange.set(key, h)
    setHoursState(h)
  }
  const now = useNow(10000)

  const fixture = useMemo(
    () => (demo ? phoneDemoSeries(roomId, metric, hours, room, design) : null),
    // the room object is rebuilt every render; its level is what changes the fixture
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [demo, roomId, metric, hours, design, room?.level],
  )
  const [loaded, error] = useLoad<Loaded | null>(
    async () => (demo ? null : { ...(await fetchHistory(link, roomId, metric, hours)), hours, at: Date.now() / 1000 }),
    demo ? 0 : hours <= 24 ? 10000 : 60000,
    [roomId, metric, hours, demo, link.home],
  )

  // leaving full screen any other way (Android back) still lets the phone turn upright again
  useEffect(() => (full && !demo ? leaveFullScreen : undefined), [full, demo])

  const data = fixture ?? loaded
  const stale = !fixture && !!loaded && loaded.hours !== hours
  const thr = data?.thresholds ?? FALLBACK_THRESHOLDS[metric] ?? FALLBACK_THRESHOLDS.co
  const until = fixture ? fixture.until : loaded?.until ?? loaded?.at ?? now / 1000
  const since = fixture ? fixture.since : loaded?.since ?? until - (loaded?.hours ?? hours) * 3600
  const shownHours = fixture ? hours : loaded?.hours ?? hours

  const offline = !room || room.level === 'unknown'
  const value = offline ? null : fixture ? fixture.live : card?.value ?? null
  const liveAt = fixture ? fixture.until : room?.lastSeen ?? now / 1000
  const band: Band | null = value == null ? null : design ? DESIGN_METHANE.band : (card ? bandOfLevel(card.level) : null) ?? bandOf(value, thr)
  const trend: Trend | null = design ? { text: 'Rising', icon: 'arrow-up-right' } : data && value != null ? trendOf(data.points, metric, thr, value, until) : null
  const valueText = value == null ? 'n/a' : design ? DESIGN_METHANE.display : fmt(value, metric)
  const unit = design ? DESIGN_METHANE.unit : m.unit

  const scale: ChartScale = useMemo(() => {
    if (design) {
      return {
        thresholds: thr, axis: { ...LEL_AXIS, ticks: [0, 25, 50] }, unit,
        tick: (v) => `${v}%`, line: (b, v) => `${BAND_LABEL[b]} ${v}%`, value: (v) => v.toFixed(0),
      }
    }
    const values = (data?.points ?? []).flatMap((p) => (p[1] == null ? [] : [p[1]]))
    if (value != null) values.push(value)
    const axis = yAxis(metric, thr, values)
    return {
      thresholds: thr, axis, unit,
      tick: (v) => `${fmtTick(v, axis.step)}${metric === 'ch4_ratio' ? '×' : ''}`,
      line: (b, v) => `${BAND_LABEL[b]} ${thresholdText(v, metric)}`,
      value: (v) => fmt(v, metric),
    }
  }, [design, data, value, metric, thr, unit])

  const chartProps = {
    scale, points: data?.points ?? [], gaps: data?.gaps ?? [], since, until, hours: shownHours, live: value, stale,
    label: `${m.name} over the last ${RANGES.find((r) => r.value === hours)?.label ?? `${hours} hours`}`,
  }
  const statusText = band ? BAND_LABEL[band] : offline ? 'Offline' : 'No reading'
  const statusColor = band ? BAND_TEXT[band] : C.elevatedText
  const liveText = offline ? (room?.lastSeen ? `Last reading ${timeOf(room.lastSeen)}` : 'No readings yet') : `Live ${timeOf(liveAt)}`
  const noData = !data && error

  if (full) {
    return (
      <LandscapeFrame>
        {(rotated) => (
          <div
            className="flex h-full flex-col gap-[10px] pt-[18px] pb-[14px]"
            style={{ paddingLeft: 'max(56px, env(safe-area-inset-left))', paddingRight: 'max(44px, env(safe-area-inset-right))' }}
          >
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-baseline gap-[14px] overflow-hidden whitespace-nowrap">
                <p className="truncate text-[14px] leading-[18px] font-semibold text-ink">
                  {m.name}
                  {room ? ` · ${room.name}` : ''}
                </p>
                <p className="text-[34px] leading-[38px] font-semibold tracking-[-1.02px] text-ink">{valueText}</p>
                <p className="text-[12.5px] leading-4" style={{ color: C.secondary }}>
                  {unit}
                </p>
                <p className="text-[13px] leading-[18px] font-semibold" style={{ color: statusColor }}>
                  {statusText}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-[10px]">
                <Dropdown value={hours} options={RANGES} onChange={setHours} align="right" />
                <CardButton
                  label="Exit full screen"
                  className="size-10"
                  onClick={() => {
                    if (!demo) leaveFullScreen()
                    back()
                  }}
                >
                  <Icon name="proom-minimize" size={18} />
                </CardButton>
              </div>
            </div>
            <div className="relative min-h-0 flex-1">
              <PhoneChart {...chartProps} layout={LANDSCAPE} className="h-full" touch="none" rotated={rotated} />
              {noData && <p className="absolute inset-x-0 top-1/3 text-center text-[14px] text-muted">Could not load the readings. Trying again…</p>}
            </div>
          </div>
        )}
      </LandscapeFrame>
    )
  }

  return (
    <div className="flex flex-col gap-[14px] px-5 pt-2 pb-4">
      <div className="flex">
        <BackLink label="Back" onClick={back} />
      </div>
      <div className="flex flex-col gap-[2px] whitespace-nowrap">
        <h1 className="font-title text-[24px] leading-[28px] font-bold text-ink">{m.name}</h1>
        <p className="text-[14px] leading-[18px]" style={{ color: C.secondary }}>
          {m.chem}
          {room?.code ? ` · Canary ${room.code}` : room ? ` · ${room.name}` : ''}
        </p>
      </div>

      <div className="flex items-end gap-[14px]">
        <div className="flex items-baseline gap-[6px] whitespace-nowrap text-ink">
          <span className="text-[60px] leading-[64px] font-semibold tracking-[-1.8px]">{valueText}</span>
          <span className="text-[15px] leading-5 opacity-70">{unit}</span>
        </div>
        <div className="flex min-w-0 flex-col gap-[2px] pb-[10px]">
          <p className="text-[17px] leading-[22px] font-semibold whitespace-nowrap" style={{ color: statusColor }}>
            {statusText}
          </p>
          <div className="flex items-center gap-1 whitespace-nowrap" style={{ color: C.secondary }}>
            {trend && !offline && <Icon name={`proom-${trend.icon}`} size={14} />}
            <p className="truncate text-[12.5px] leading-4">{trend && !offline ? `${trend.text} · ${liveText}` : liveText}</p>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <Dropdown value={hours} options={RANGES} onChange={setHours} />
        <CardButton
          className="h-[38px] gap-2 pr-4 pl-[14px]"
          onClick={() => {
            if (!demo) enterFullScreen()
            go({ name: 'sensor', room: roomId, metric, full: true })
          }}
        >
          <Icon name="proom-maximize" size={18} />
          Full screen
        </CardButton>
      </div>

      <div className="relative">
        <PhoneChart {...chartProps} layout={PORTRAIT} className="h-[390px]" />
        {noData && <p className="absolute inset-x-0 top-1/3 text-center text-[14px] text-muted">Could not load the readings. Trying again…</p>}
      </div>
      <p className="text-[12.5px] leading-4 text-muted">Drag across the chart to see earlier readings</p>
    </div>
  )
}
