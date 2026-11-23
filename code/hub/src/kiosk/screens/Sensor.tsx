import { useMemo, useState } from 'react'
import { api, usePoll, type Series } from '../api'
import type { ScreenProps } from '../routes'
import { BackLink, Dropdown, Icon, timeOf, useNow } from '../ui'
import { demoHours, demoRoom, demoSeries } from './room.demo'
import { SensorChart } from './sensorChart'
import {
  BAND_COLOR, BAND_LABEL, BAND_TEXT, bandOf, bandOfLevel, C, FALLBACK_THRESHOLDS, fmt, legendRanges, meta, trendOf, type Band,
} from './sensorMeta'

// Sensor detail: Methane 6:339 (1 hour, tooltip on the peak) · Stuffiness 6:454 (24 hours) ·
// Elevated overnight 22:1406 (6 hours, advice) · CO with an offline gap 22:1519 (24 hours).

const RANGES = [
  { value: 1, label: '1 hour' },
  { value: 6, label: '6 hours' },
  { value: 24, label: '24 hours' },
  { value: 168, label: '7 days' },
]

type Loaded = Series & { since?: number; until?: number; hours: number; at: number }

export function Sensor(props: ScreenProps & { roomId: string; metric: string }) {
  const { link, go, demo, roomId, metric } = props
  const room = demoRoom(link.rooms.find((r) => r.id === roomId))
  const m = meta(metric)
  const card = room?.metrics.find((x) => x.key === metric)
  const alerting = card?.level === 'attention' || card?.level === 'danger'
  const [hours, setHours] = useState<number>(() => (demo ? demoHours(roomId, metric, room) : null) ?? (alerting ? 1 : 24))
  const now = useNow(10000)

  const fixture = useMemo(() => (demo ? demoSeries(roomId, metric, hours, room) : null), [demo, roomId, metric, hours, room?.level])
  const [loaded] = usePoll<Loaded | null>(
    async () => (demo ? null : { ...(await api.history(roomId, metric, hours)), hours, at: Date.now() / 1000 }),
    demo ? 0 : hours <= 24 ? 10000 : 60000,
    [roomId, metric, hours, demo],
  )

  const data = fixture ?? loaded
  const thr = data?.thresholds ?? FALLBACK_THRESHOLDS[metric] ?? FALLBACK_THRESHOLDS.co
  const until = fixture ? fixture.end : loaded?.until ?? loaded?.at ?? now / 1000
  const span = (fixture ? hours : loaded?.hours ?? hours) * 3600
  const since = fixture ? fixture.end - span : loaded?.since ?? until - span

  const offline = !room || room.level === 'unknown'
  const live = fixture ? (offline ? null : fixture.now) : offline ? null : card?.value ?? null
  const liveAt = fixture ? fixture.end : room?.lastSeen ?? now / 1000
  const band: Band | null = live == null ? null : (card && !fixture ? bandOfLevel(card.level) : null) ?? bandOf(live, thr)
  const trend = data && live != null ? trendOf(data.points, metric, thr, live, until) : null
  const ranges = legendRanges(metric, thr)
  const advice = band === 'elevated' || band === 'danger' ? m.advice[band] : null
  const lastReading = room?.lastSeen ?? null

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col pt-5 pr-10 pl-[46px]">
      <BackLink label={room?.name ?? 'Back'} onClick={() => go(room ? { name: 'room', room: room.id } : { name: 'home' })} />

      <div className="flex items-start justify-between pt-[18px] pl-[2px]">
        <div className="flex flex-col gap-[10px] whitespace-nowrap">
          <h1 className="font-title text-[24px] leading-[28px] font-bold text-ink">{m.name}</h1>
          <p className="text-[15px] leading-5" style={{ color: C.secondary }}>
            {m.chem}
            {room?.code ? ` · Canary ${room.code}` : ''}
          </p>
        </div>
        <Dropdown value={hours} options={RANGES} onChange={setHours} className="mt-[9px]" />
      </div>

      <div className="flex min-h-0 flex-1 gap-[17px] pt-[22px] pl-[2px]">
        <div className="flex h-[404px] w-[190px] shrink-0 flex-col justify-between overflow-hidden">
          <div className="flex flex-col">
            <div className="flex items-center gap-2 pl-[2px]">
              <span
                className="size-2 rounded-full"
                style={{ background: offline ? C.faint : C.clear, boxShadow: offline ? undefined : `0 0 0 4px ${C.clear}38` }}
              />
              <p className="text-[12.5px] leading-4 whitespace-nowrap text-muted">
                {offline ? (lastReading ? `Offline · Last reading ${timeOf(lastReading)}` : 'Offline') : `Live · ${timeOf(liveAt)}`}
              </p>
            </div>
            <div className="flex items-baseline gap-2 pt-[10px] whitespace-nowrap">
              <p className={`text-[72px] leading-[80px] font-semibold tracking-[-1.2px] ${live == null ? 'text-faint' : 'text-ink'}`}>
                {live == null ? 'n/a' : fmt(live, metric)}
              </p>
              <p className="text-[15px] leading-5 text-ink opacity-70">{m.unit}</p>
            </div>
            <p className="text-[17px] leading-[22px] font-semibold" style={{ color: band ? BAND_TEXT[band] : 'var(--color-muted)' }}>
              {band ? BAND_LABEL[band] : offline ? 'Offline' : 'No reading'}
            </p>
            {trend && (
              <div className="flex items-center gap-[6px] pt-2" style={{ color: C.secondary }}>
                <Icon name={trend.icon} size={16} />
                <p className="text-[13.5px] leading-[18px] whitespace-nowrap">{trend.text}</p>
              </div>
            )}
            {advice && band && (
              <div className="flex items-start gap-2 pt-4">
                <Icon name="warning" size={16} style={{ color: band === 'danger' ? C.danger : C.elevatedText }} />
                <p className="flex-1 text-[13px] leading-[18px] text-ink">{advice}</p>
              </div>
            )}
          </div>
          <div className="flex flex-col">
            {(['danger', 'elevated', 'fair', 'clear'] as const).map((b) => (
              <div key={b} className="flex h-7 w-[190px] items-center gap-[10px]">
                <span className="h-[3px] w-[14px] shrink-0 rounded-[2px]" style={{ background: BAND_COLOR[b] }} />
                <p className="flex-1 text-[13px] leading-[18px] text-ink">{BAND_LABEL[b]}</p>
                <p className="text-[12px] leading-4 whitespace-nowrap text-muted">{ranges[b]}</p>
              </div>
            ))}
          </div>
        </div>

        {data ? (
          <SensorChart
            metric={metric}
            points={data.points}
            gaps={data.gaps}
            thresholds={thr}
            since={since}
            until={until}
            hours={fixture ? hours : loaded?.hours ?? hours}
            live={live}
            tipAt={fixture?.tipAt}
            stale={!fixture && !!loaded && loaded.hours !== hours}
          />
        ) : (
          <div className="flex h-[412px] w-[632px] items-center justify-center text-[14px] text-muted">Loading the history…</div>
        )}
      </div>
    </div>
  )
}
