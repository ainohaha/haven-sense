import type { LogEvent } from '../api'
import { sentence } from '../ui'

// The History log: turns the hub's events (GET /api/events, newest first) into the design's
// rows ("Methane rising", "Alarm silenced" ...), the filters, day groups and the CSV export.

export type FilterKey = 'all' | 'ch4_lel' | 'co' | 'co2' | 'voc' | 'nox' | 'pm25' | 'actions'
export type SensorKey = Exclude<FilterKey, 'all' | 'actions'>

export const SENSORS: { key: SensorKey; label: string; noun: string; color: string }[] = [
  { key: 'ch4_lel', label: 'Methane', noun: 'methane', color: 'var(--color-gas)' },
  { key: 'co', label: 'Carbon monoxide', noun: 'carbon monoxide', color: 'var(--color-co)' },
  { key: 'co2', label: 'Stuffiness', noun: 'stuffiness', color: 'var(--color-co2)' },
  { key: 'voc', label: 'Chemical fumes', noun: 'chemical fume', color: 'var(--color-voc)' },
  { key: 'nox', label: 'Combustion fumes', noun: 'combustion fume', color: 'var(--color-nox)' },
  { key: 'pm25', label: 'Fine particles', noun: 'fine particle', color: 'var(--color-pm)' },
]

export const RANGES = [
  { value: 24, label: 'Last 24 hours' },
  { value: 168, label: 'Last 7 days' },
  { value: 720, label: 'Last 30 days' },
]
export const rangeWords = (h: number) => (h <= 24 ? 'the last 24 hours' : h <= 168 ? 'the last 7 days' : 'the last 30 days')

// Status colours from the design (status/clear-text and status/elevated-text have no project token)
export const STATUS = {
  clear: { text: 'Clear', color: '#3e9b65' },
  fair: { text: 'Fair', color: 'var(--color-fair)' },
  attention: { text: 'Elevated', color: '#c0620f' },
  danger: { text: 'Danger', color: 'var(--color-danger)' },
  action: { text: 'Action', color: 'var(--color-muted)' },
  offline: { text: 'Offline', color: 'var(--color-muted)' },
  system: { text: 'Hub', color: 'var(--color-muted)' },
} as const
export type Status = (typeof STATUS)[keyof typeof STATUS]

export type Row = {
  id: string
  ts: number // unix seconds
  type: 'reading' | 'action' | 'system' // filled sensor dot / hollow ring / faint ring
  filter: SensorKey | 'actions' | null // null: shown under Everything only
  title: string
  detail: string
  room: string | null
  status: Status
}

export const ACTION_RING = '#66775f' // text/secondary in the design

export function dotColor(r: Row) {
  return r.filter && r.filter !== 'actions' ? SENSORS.find((s) => s.key === r.filter)!.color : 'var(--color-muted)'
}

export function matches(r: Row, f: FilterKey) {
  return f === 'all' || r.filter === f
}

// ---------------------------------------------------------------- events to rows

const SEV = ['clear', 'fair', 'attention', 'danger']

/** Who did it: "On Haven Hub", "Haven app" */
export function byText(by: unknown): string | null {
  if (typeof by !== 'string' || !by) return null
  if (by === 'hub screen' || by === 'hub') return 'On Haven Hub'
  if (by === 'phone' || by === 'app') return 'Haven app'
  return sentence(by)
}

function metricOf(e: LogEvent): string | null {
  const k = (e.metric as string | undefined) ?? (e.worst === 'plume' ? (e.confirmed_by as string | null) ?? 'plume' : e.worst) ?? null
  return k === 'co_exposure' ? 'co' : k
}

/** "24% LEL", "1,240 ppm", "41 µg/m³" (level events carry a value once the hub sends one) */
export function valueText(metric: string | null, v: unknown): string | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  switch (metric) {
    case 'ch4_lel':
      return `${Math.round(v)}% LEL`
    case 'co':
    case 'co2':
      return `${Math.round(v).toLocaleString('en-US')} ppm`
    case 'voc':
      return `VOC index ${Math.round(v)}`
    case 'nox':
      return `NOₓ index ${Math.round(v)}`
    case 'pm25':
    case 'pm10':
      return `${Math.round(v)} µg/m³`
    case 'rh':
      return `${Math.round(v)}% humidity`
    default:
      return null
  }
}

const SECTION: Record<string, string> = {
  alerts: 'Alerts', display: 'Display', sharing: 'Sharing', network: 'Network', software: 'Software', hub: 'Hub name', rooms: 'Rooms',
}

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')

/**
 * rooms: id -> name (settings), devices: device id -> room id, for events that only carry ids.
 * Returns rows newest first.
 */
export function toRows(events: LogEvent[], rooms: Record<string, string>, devices: Record<string, string> = {}): Row[] {
  const lastMetric = new Map<string, string | null>() // room -> metric of its last non-clear level
  const out: Row[] = []
  const oldestFirst = [...events].sort((a, b) => a.ts - b.ts || a.id - b.id)
  // A camera plume usually comes with a level change in the same instant: show that one row only
  const levelAt = (room: string | null, ts: number) => events.some((x) => x.kind === 'level' && x.room === room && Math.abs(x.ts - ts) < 3)
  for (const e of oldestFirst) {
    if ((e.kind === 'plume' || e.kind === 'plume_clear') && levelAt(e.room, e.ts)) continue
    const roomName = (e.room_name as string | undefined) ?? (e.room ? rooms[e.room] : undefined) ?? null
    const base = { id: String(e.id), ts: e.ts, room: roomName }
    const action = (title: string, detail: string | null = null): Row => ({
      ...base, type: 'action', filter: 'actions', title, detail: detail ?? '', status: STATUS.action,
    })
    const system = (title: string, detail: string, status: Status = STATUS.system): Row => ({ ...base, type: 'system', filter: null, title, detail, status })
    let row: Row | null = null
    switch (e.kind) {
      case 'level': {
        const lvl = e.level ?? ''
        const prev = e.previous ?? ''
        const room = e.room ?? ''
        if (lvl === 'offline') {
          row = system('Bird offline', join(roomName), STATUS.offline)
          break
        }
        if (!SEV.includes(lvl)) break // warming up, no sensor
        if (!SEV.includes(prev)) {
          if (lvl === 'clear') {
            row = system('Bird back online', join(roomName), STATUS.clear)
            break
          }
        }
        let metric = metricOf(e)
        if (lvl === 'clear') metric = metric ?? lastMetric.get(room) ?? null
        else lastMetric.set(room, metric)
        // PM10 files under Fine particles; humidity has no filter of its own (Everything)
        const sensor = SENSORS.find((s) => s.key === (metric === 'pm10' ? 'pm25' : metric))
        const name = metric === 'pm10' ? 'Coarse particles' : metric === 'rh' ? 'Humidity' : sensor?.label ?? 'Air quality'
        const up = !SEV.includes(prev) || SEV.indexOf(lvl) > SEV.indexOf(prev)
        const title =
          metric === 'plume' ? (lvl === 'clear' ? 'Camera view clear' : 'Gas seen on camera')
          : lvl === 'clear' ? `${name} back to normal`
          : !up ? `${name} falling`
          : lvl === 'danger' ? `${name} reached danger level`
          : lvl === 'attention' ? `${name} elevated`
          : `${name} rising`
        row = {
          ...base, type: 'reading', filter: metric === 'plume' ? 'ch4_lel' : sensor?.key ?? null, title,
          detail: join(valueText(metric, e.value), roomName), status: STATUS[lvl as 'clear' | 'fair' | 'attention' | 'danger'],
        }
        break
      }
      case 'plume':
        row = { ...base, type: 'reading', filter: 'ch4_lel', title: 'Gas seen on camera', detail: join('Camera', roomName), status: STATUS.attention }
        break
      case 'plume_clear':
        row = { ...base, type: 'reading', filter: 'ch4_lel', title: 'Camera view clear', detail: join('Camera', roomName), status: STATUS.clear }
        break
      case 'hush':
        row = action('Alarm silenced', join(byText(e.by), roomName))
        break
      case 'hush_end': {
        const reason = String(e.reason ?? '')
        if (reason.startsWith('cancelled by ')) row = action('Alarm unsilenced', join(byText(reason.slice(13)), roomName))
        else if (reason === 'time up') row = system('Alarm back on', join('Silence ended after 5 minutes', roomName))
        else if (reason === 'level rose') row = system('Alarm back on', join('Level rose', roomName))
        break // "room clear": the "back to normal" row says it
      }
      case 'privacy': {
        const devRoom = devices[String(e.device ?? '')]
        row = action(e.on ? 'Camera privacy on' : 'Camera privacy off', join(devRoom ? rooms[devRoom] ?? devRoom : null))
        break
      }
      case 'emergency':
        row = action('Emergency alert sent', join(byText(e.by), roomName))
        break
      case 'settings': {
        const s = Array.isArray(e.sections) ? (e.sections as string[]).map((k) => SECTION[k] ?? sentence(k)) : []
        row = action('Settings changed', s.join(', '))
        break
      }
      case 'window':
        row = action(e.open === true ? 'Window marked open' : e.open === false ? 'Window marked closed' : 'Window mark cleared', join(byText(e.by), roomName))
        break
      case 'window_advice': {
        const why = Array.isArray(e.reasons) ? (e.reasons as string[])[0] ?? '' : ''
        row = system(e.text ? `Window advice: ${String(e.text)}` : 'Window advice cleared', join(why || null, roomName))
        break
      }
      case 'rain_check': {
        const seen = e.seen ? 'rain seen' : 'no rain seen'
        const radar = e.radar === true ? `radar ${String(e.rate)} mm/h` : e.radar === false ? 'radar dry' : 'radar unknown'
        row = action(e.agree === false ? 'Rain check: radar disagrees' : 'Rain check', join(`${seen}, ${radar}`, byText(e.by)))
        break
      }
      case 'bird_added':
        row = action('Bird added', join(roomName))
        break
      case 'bird_removed':
        row = action('Bird removed', join(roomName))
        break
      case 'room_renamed':
        row = action('Room renamed', roomName ? `Now called ${roomName}` : '')
        break
      case 'selftest': {
        const p = Number(e.passed)
        const t = Number(e.total)
        row = action(p === t ? 'Self-test passed' : `Self-test: ${p} of ${t} passed`, join(roomName))
        break
      }
      case 'calibrated': {
        const n = Array.isArray(e.metrics) ? e.metrics.length : 0
        row = action('Sensors calibrated', join(n ? `${n} sensor${n === 1 ? '' : 's'}` : null, roomName))
        break
      }
      case 'hub_restart':
        row = action('Hub restarted', 'On Haven Hub')
        break
      default:
        row = system(sentence(e.kind.replace(/_/g, ' ')), join(roomName))
    }
    if (row) out.push(row)
  }
  return out.reverse()
}

// ---------------------------------------------------------------- day groups

const dayKey = (s: number) => new Date(s * 1000).toDateString()

/** "Today" + "Tue, Nov 8"; older days: "Sunday" + "Nov 6" */
export function dayLabel(s: number, nowMs: number): { day: string; date: string } {
  const d = new Date(s * 1000)
  const today = new Date(nowMs)
  const yest = new Date(nowMs)
  yest.setDate(today.getDate() - 1)
  const short = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  if (d.toDateString() === today.toDateString()) return { day: 'Today', date: short }
  if (d.toDateString() === yest.toDateString()) return { day: 'Yesterday', date: short }
  return { day: d.toLocaleDateString('en-US', { weekday: 'long' }), date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) }
}

export function byDay(rows: Row[]): Row[][] {
  const groups: Row[][] = []
  for (const r of rows) {
    const g = groups[groups.length - 1]
    if (g && dayKey(g[0].ts) === dayKey(r.ts)) g.push(r)
    else groups.push([r])
  }
  return groups
}

// ---------------------------------------------------------------- CSV

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const pad = (n: number) => String(n).padStart(2, '0')

export function categoryOf(r: Row) {
  if (r.filter === 'actions') return 'Action'
  return SENSORS.find((s) => s.key === r.filter)?.label ?? 'Hub'
}

/** One line per entry, oldest first (what a technician or a spreadsheet expects) */
export function toCsv(rows: Row[]): string {
  const head = ['Date', 'Time', 'Category', 'Event', 'Details', 'Room', 'Status']
  const lines = [...rows].sort((a, b) => a.ts - b.ts).map((r) => {
    const d = new Date(r.ts * 1000)
    return [
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}`, categoryOf(r), r.title,
      detailOnly(r), r.room ?? '', r.status.text,
    ].map(cell).join(',')
  })
  // The byte order mark makes spreadsheet apps read µ, ₓ and ’ as UTF-8
  return '\ufeff' + [head.join(','), ...lines].join('\r\n') + '\r\n'
}

/** The detail line without the room (the CSV has a Room column) */
function detailOnly(r: Row) {
  if (!r.room) return r.detail
  if (r.detail === r.room) return ''
  return r.detail.endsWith(` · ${r.room}`) ? r.detail.slice(0, -r.room.length - 3) : r.detail
}

export function csvName(nowMs: number) {
  const d = new Date(nowMs)
  return `haven-history-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.csv`
}
