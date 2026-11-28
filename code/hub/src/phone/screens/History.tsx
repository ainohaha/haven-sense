import { useMemo, useState } from 'react'
import { byDay, csvName, dayLabel, dotColor, matches, RANGES, rangeWords, SENSORS, toCsv, toRows, ACTION_RING, type FilterKey, type Row } from '../../kiosk/screens/historyLog'
import { Icon, timeOf, useNow } from '../../kiosk/ui'
import { fetchEvents, useLoad } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { PageTitle } from '../ui'
import { DEMO_FILTER, DEMO_NOW, DEMO_RANGE, DEMO_ROWS, DEMO_SHEET } from './historyDemo'
import { Dropdown, PC, Sheet, SheetOption, useToast } from './settingsUi'

// History (Figma 31:3073): the hub's event log as a timeline, newest first, grouped by day.
// Time range dropdown (24 hours, 7 days, 30 days), filter picker in a bottom sheet (Everything,
// the six sensors, Actions), share button: the CSV through the phone's share sheet, or a download.

const RING = '#b9bdb6' // day header and hub entries (hollow, faint)
const RAIL = '#e9e7e0'

const FILTERS: { key: FilterKey; label: string; dot?: string; ring?: string }[] = [
  { key: 'all', label: 'Everything' },
  ...SENSORS.map((s) => ({ key: s.key as FilterKey, label: s.label, dot: s.color })),
  { key: 'actions', label: 'Actions', ring: ACTION_RING },
]

export function History({ link, demo }: PhoneProps & { route: PhoneRoute }) {
  const [hours, setHours] = useState(demo ? DEMO_RANGE : 168)
  const [filter, setFilter] = useState<FilterKey>(demo ? DEMO_FILTER : 'all')
  const [picking, setPicking] = useState(demo && DEMO_SHEET === 'filter')
  const [toast, say] = useToast()
  const liveNow = useNow(60000)
  const now = demo ? DEMO_NOW : liveNow

  const [events, error, reload] = useLoad(() => (demo ? Promise.resolve([]) : fetchEvents(link, hours)), demo ? 0 : 30000, [hours, demo, link.home])

  // room and device names for events that only carry ids
  const roomKey = link.rooms.map((r) => `${r.id}=${r.name}`).join('|')
  const devKey = link.devices.map((d) => `${d.id}=${d.room}`).join('|')
  const rows: Row[] | null = useMemo(() => {
    if (demo) return DEMO_ROWS.filter((r) => r.ts >= DEMO_NOW / 1000 - hours * 3600)
    if (!events) return null
    const rooms = Object.fromEntries(link.rooms.map((r) => [r.id, r.name]))
    const devices = Object.fromEntries(link.devices.map((d) => [d.id, d.room]))
    return toRows(events, rooms, devices)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, events, hours, roomKey, devKey])

  const shown = useMemo(() => (rows ?? []).filter((r) => matches(r, filter)), [rows, filter])
  const groups = useMemo(() => byDay(shown), [shown])
  const filterLabel = FILTERS.find((f) => f.key === filter)!.label

  const share = async () => {
    if (!shown.length) return say('Nothing to share in this range', false)
    const name = csvName(Date.now())
    const blob = new Blob([toCsv(shown)], { type: 'text/csv' })
    const file = new File([blob], name, { type: 'text/csv' })
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Haven history' })
        return
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return // closed the share sheet
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    say('History saved as a spreadsheet file')
  }

  return (
    <div className="flex flex-col gap-10 px-5 pt-2 pb-6">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <PageTitle>History</PageTitle>
          <button
            aria-label="Share the history"
            onClick={share}
            className="relative flex size-10 items-center justify-center rounded-full bg-sidebar text-ink before:absolute before:-inset-[2px] before:content-['']"
          >
            <Icon name="plist-share" size={20} />
          </button>
        </div>
        <div className="flex items-center justify-between">
          <Dropdown label="Time range" value={hours} onChange={setHours} options={RANGES.map((r) => ({ value: r.value, label: r.label }))} />
          <button
            onClick={() => setPicking(true)}
            aria-haspopup="dialog"
            className="-my-[3px] -mr-1 flex h-11 items-center gap-1 pr-1 pl-2 text-[14px] leading-[18px] whitespace-nowrap"
          >
            <span className="text-muted">Showing</span>
            <span className="font-semibold text-ink">{filterLabel}</span>
            <Icon name="chevron-down" size={16} className="text-ink" />
          </button>
        </div>
      </div>

      {rows == null ? (
        <Note>{error ? `Could not load the history. ${error}` : 'Loading…'}{error && <RetryButton onClick={reload} />}</Note>
      ) : !shown.length ? (
        <Note>
          {filter === 'all' ? `Nothing happened in ${rangeWords(hours)}.` : `No ${filterLabel.toLowerCase()} entries in ${rangeWords(hours)}.`}
        </Note>
      ) : (
        <div className="relative flex flex-col gap-[15px]">
          <span aria-hidden className="absolute top-2 bottom-6 left-[4.25px] w-[1.5px]" style={{ background: RAIL }} />
          {groups.map((g) => {
            const { day, date } = dayLabel(g[0].ts, now)
            return (
              <section key={g[0].id} className="contents">
                <h2 className="flex items-center gap-2 pt-[2px] pb-[10px]">
                  <span className="relative size-[10px] shrink-0 rounded-full border bg-bg" style={{ borderColor: RING }} />
                  <span className="flex items-baseline gap-[6px] pl-2 whitespace-nowrap">
                    <span className="text-[14px] leading-[18px] font-semibold text-ink">{day}</span>
                    <span className="text-[12.5px] leading-4 text-muted">{date}</span>
                  </span>
                </h2>
                {g.map((r) => (
                  <LogRow key={r.id} row={r} />
                ))}
              </section>
            )
          })}
        </div>
      )}

      {picking && (
        <Sheet title="Show" onClose={() => setPicking(false)}>
          <div role="radiogroup" aria-label="Show">
            {FILTERS.map((f) => (
              <SheetOption
                key={f.key}
                label={f.label}
                dot={f.dot}
                ring={f.ring}
                on={filter === f.key}
                onClick={() => {
                  setFilter(f.key)
                  setPicking(false)
                }}
              />
            ))}
          </div>
        </Sheet>
      )}
      {toast}
    </div>
  )
}

function LogRow({ row }: { row: Row }) {
  const dot =
    row.type === 'reading' ? { background: dotColor(row) }
    : row.type === 'action' ? { border: `2px solid ${ACTION_RING}`, background: 'var(--color-bg)' }
    : { border: `1.5px solid ${RING}`, background: 'var(--color-bg)' }
  const detail = [timeOf(row.ts), row.detail].filter(Boolean).join(' · ')
  return (
    <div className="flex w-full items-start gap-4 pb-[22px]">
      <span className="relative mt-1 size-[10px] shrink-0 rounded-full" style={dot} />
      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className="text-[14.5px] leading-[18px] font-medium text-ink">{row.title}</span>
        <span className="text-[12.5px] leading-4 text-muted">{detail}</span>
      </span>
      <span className="shrink-0 text-[13px] leading-[18px] font-semibold whitespace-nowrap" style={{ color: row.status.color }}>
        {row.status.text}
      </span>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col items-start gap-3 text-[14px] leading-5 text-muted">{children}</div>
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="-ml-1 h-11 px-1 text-[14px] font-semibold" style={{ color: PC.secondary }}>
      Try again
    </button>
  )
}
