import { useMemo, useState } from 'react'
import type { ScreenProps } from '../routes'
import { Button, Dropdown, timeOf, useNow } from '../ui'
import { DEMO_EXPORT, DEMO_FILTER, DEMO_RANGE } from './history.demo'
import { ExportDialog } from './historyExport'
import { ACTION_RING, byDay, dayLabel, dotColor, matches, RANGES, rangeWords, SENSORS, type FilterKey, type Row } from './historyLog'
import { Caption, useRows } from './historyParts'

// History: Log 3:2 · Export dialog 4:145 · Empty state 17:1152 · Time range menu open 56:3540.
// The log comes from the hub's local event store (GET /api/events), so it works with no internet.

/** 10 px timeline marker: filled sensor dot, or a ring for actions and day headers */
function Marker({ kind, color }: { kind: 'reading' | 'action' | 'system' | 'day'; color?: string }) {
  const ring = kind === 'action' ? `2px solid ${ACTION_RING}` : kind === 'reading' ? undefined : '1.5px solid #bcbfb9'
  return (
    <span className="flex h-[14px] w-[30px] shrink-0 items-end justify-center">
      <span className="relative size-[10px] rounded-full" style={{ background: kind === 'reading' ? color : 'var(--color-bg)', border: ring }} />
    </span>
  )
}

function Filter({ label, on, onClick, dot, ring }: { label: string; on: boolean; onClick: () => void; dot?: string; ring?: boolean }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`flex h-[30px] w-[170px] shrink-0 items-center gap-[10px] text-left text-[14px] leading-[18px] whitespace-nowrap ${on ? 'font-semibold text-ink' : 'text-[#66775f]'}`}
    >
      {dot && <span className="size-2 shrink-0 rounded-full" style={{ background: dot }} />}
      {ring && <span className="size-2 shrink-0 rounded-full border-[1.5px]" style={{ borderColor: ACTION_RING }} />}
      {label}
    </button>
  )
}

function LogRow({ row }: { row: Row }) {
  return (
    <div className="flex items-start pt-3 pb-4">
      <p className="w-[72px] shrink-0 text-right text-[12.5px] leading-[18px] whitespace-nowrap text-muted">{timeOf(row.ts)}</p>
      <Marker kind={row.type} color={dotColor(row)} />
      <div className="flex min-w-0 flex-1 flex-col gap-[2px] pl-[10px]">
        <p className="truncate text-[14.5px] leading-[18px] font-medium text-ink">{row.title}</p>
        {row.detail && <p className="truncate text-[12.5px] leading-4 text-muted">{row.detail}</p>}
      </div>
      <p className="w-20 shrink-0 text-right text-[13px] leading-[18px] font-semibold whitespace-nowrap" style={{ color: row.status.color }}>
        {row.status.text}
      </p>
    </div>
  )
}

function DayHeader({ ts, nowMs }: { ts: number; nowMs: number }) {
  const l = dayLabel(ts, nowMs)
  return (
    <div className="flex h-[34px] shrink-0 items-start">
      <span className="w-[72px] shrink-0" />
      <Marker kind="day" />
      <div className="flex items-baseline gap-2 pl-[10px] whitespace-nowrap">
        <p className="text-[13px] leading-[18px] font-semibold text-ink">{l.day}</p>
        <p className="text-[12.5px] leading-4 text-muted">{l.date}</p>
      </div>
    </div>
  )
}

function Empty({ filter, hours, allClear, onWider }: { filter: FilterKey; hours: number; allClear: boolean; onWider: (() => void) | null }) {
  const sensor = SENSORS.find((s) => s.key === filter)
  const when = rangeWords(hours)
  const title = sensor ? `No ${sensor.noun} changes in ${when}` : filter === 'actions' ? `No actions in ${when}` : `Nothing logged in ${when}`
  const text =
    filter === 'actions' ? 'Nobody silenced an alarm, changed a setting or added a bird.'
    : allClear ? 'Readings stayed Clear in every room.'
    : 'No levels changed in that time.'
  return (
    <div className="flex flex-col items-center gap-[6px] pt-[230px] text-center">
      <p className="text-[16.5px] leading-[22px] font-medium whitespace-nowrap text-ink">{title}</p>
      <p className="text-[14px] leading-[18px] whitespace-nowrap text-muted">{text}</p>
      {onWider && (
        <div className="pt-2">
          <Button variant="ghost" onClick={onWider}>
            {hours < 168 ? 'Show last 7 days' : 'Show last 30 days'}
          </Button>
        </div>
      )}
    </div>
  )
}

export function History(props: ScreenProps) {
  const { demo, link } = props
  const [hours, setHours] = useState(demo ? DEMO_RANGE : 168)
  const [filter, setFilter] = useState<FilterKey>(demo ? DEMO_FILTER : 'all')
  const [exporting, setExporting] = useState(demo && DEMO_EXPORT)
  useNow(60000) // keeps "Today" / "Yesterday" right past midnight
  const { rows, failed, nowMs } = useRows(props, hours)
  const shown = useMemo(() => (rows ?? []).filter((r) => matches(r, filter)), [rows, filter])
  const days = useMemo(() => byDay(shown), [shown])
  const allClear = link.rooms.every((r) => r.level === 'clear' || r.level === 'none')

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col pt-[30px] pr-10 pl-12">
      <header className="flex h-[52px] shrink-0 items-center justify-between">
        <div className="flex flex-col gap-1 whitespace-nowrap">
          <h1 className="font-title text-[24px] leading-[28px] font-medium tracking-[0.24px] text-heading">History</h1>
          <p className="text-[15px] leading-5 text-[#66775f]">Air quality changes and actions across your home</p>
        </div>
        <div className="flex items-center gap-3">
          <Dropdown value={hours} options={RANGES} onChange={setHours} />
          <Button icon="export" onClick={() => setExporting(true)} className="w-[120px]">
            Export log
          </Button>
        </div>
      </header>

      <div className="relative mt-[22px] flex min-h-0 flex-1 gap-[15px]">
        <nav aria-label="Filter the log" className="flex w-[170px] shrink-0 flex-col">
          <Filter label="Everything" on={filter === 'all'} onClick={() => setFilter('all')} />
          <Caption className="pt-4 pb-[6px]">Air quality</Caption>
          {SENSORS.map((s) => (
            <Filter key={s.key} label={s.label} dot={s.color} on={filter === s.key} onClick={() => setFilter(s.key)} />
          ))}
          <Caption className="pt-4 pb-[6px]">People</Caption>
          <Filter label="Actions" ring on={filter === 'actions'} onClick={() => setFilter('actions')} />
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {rows == null ? (
            <p className="pt-[230px] text-center text-[14px] leading-[18px] text-muted">{failed ? 'Can’t reach the hub right now. Trying again…' : 'Loading…'}</p>
          ) : !days.length ? (
            <Empty filter={filter} hours={hours} allClear={demo || allClear} onWider={hours < 720 ? () => setHours(hours < 168 ? 168 : 720) : null} />
          ) : (
            <div className="relative pb-[90px]">
              <span className="absolute top-[10px] bottom-[90px] left-[86.25px] w-[1.5px] bg-[#e9e7e0]" />
              {days.map((g) => (
                <div key={g[0].id} className="relative">
                  <DayHeader ts={g[0].ts} nowMs={nowMs} />
                  {g.map((r) => (
                    <LogRow key={r.id} row={r} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Older rows fade out under the bottom edge (Figma "Scroll fade") */}
        <div className="pointer-events-none absolute bottom-0 left-[185px] -right-10 h-[110px] bg-gradient-to-b from-bg/0 to-bg to-80%" />
      </div>

      {exporting && <ExportDialog {...props} initialHours={hours} onClose={() => setExporting(false)} />}
    </div>
  )
}
