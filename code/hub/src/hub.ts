import { useEffect, useRef, useState } from 'react'
import { CLOUD, HUB_SILENT_S, sendCommand, useCloudData, useSession } from './cloud'

// Live link to the Haven hub (backend/haven_hub.py, Flask), from one of two sources:
//  - local (the Pi's kiosk, or a browser on the HavenHub / home Wi-Fi): the hub serves this
//    dashboard, so the hub is the page's own origin. Polls GET /api/state (overall + every
//    room, metric cards already evaluated by the hub) and GET /api/devices once a second.
//    For development point it elsewhere: VITE_HUB_URL=http://localhost:8010 pnpm dev
//  - cloud (the phone app, built with VITE_SUPABASE_URL): the same JSON, which the hub
//    uploads to Supabase every 2 s, live from anywhere (cloud.ts). No camera picture there.
// Both give the screens the same data, so App.tsx doesn't care which one it is.

export type Safety = 'clear' | 'attention' | 'danger'

// unknown = no value (warming up, offline, no sensor); none = room has no device
export type Level = 'unknown' | 'clear' | 'fair' | 'attention' | 'danger' | 'none'

export type Metric = {
  key: string
  name: string
  detail: string
  unit: string
  color: string
  value: number | null
  display: string
  level: Level
  status: string
  fill: number // meter fill, 0-100
}

export type HubRoom = {
  id: string
  name: string
  level: Level
  label: string
  fill: number // 0-100
  worst: string | null // metric key driving the level, or "plume"
  streamUrl: string | null // the hub's relay of the camera with the plume overlay
  plume: boolean
  camera: CameraInfo | null
  metrics: Metric[]
  devices: HubDevice[]
  temp: number | null
  humidity: number | null
  hushS: number // > 0: someone dismissed the alarm; the speaker is quiet this many more seconds
  privacy: boolean // the room's camera is in privacy mode
  cameraDevice: string | null // gas node id of the room's camera
  cameraNote: string | null // why there is no live picture (cloud: only at home)
  icon: string // room icon name (registry.ROOM_ICONS)
  code: string | null // Canary code, e.g. "KB-01"
  lastSeen: number | null // newest report from any of the room's devices (unix s)
  alertSince: number | null // start of the current Elevated / Danger stretch
  hushAt: number | null
  hushBy: string | null
  confirmedBy: string | null // what made it GET OUT: a metric key, or "co_exposure"
  coExposure: number // 1.0 = sustained-CO GET OUT
  airflow: CameraAirflow | null // camera: air moving in view right now
  ventilation: Ventilation | null // fresh-air rate and where the air comes from
}

// Hub-side BOS on a gas node's camera
export type CameraInfo = {
  streaming: boolean
  plume: boolean
  fps: number
  phase: 'ref' | 'noise' | 'run'
  usable: number // blocks watched (the whole view)
  textured?: number // of those, blocks with enough detail for the most sensitive detection
  cluster: number
  moving?: boolean // a person or object passing in view: plumes are ignored meanwhile
  privacy?: boolean // privacy mode: no picture is shown anywhere, detection keeps running
  airflow?: CameraAirflow
}

// Which way warm/cool air (or gas) moves in the camera's view, measured from the refraction
// pattern (backend/airflow.py). Directions are in the picture; active is false without clear motion.
export type CameraAirflow = {
  active: boolean
  words?: string // "moving right", "rising to the left" ...
  dir_deg?: number // 0 = right, 90 = up
  dx?: number
  dy?: number
  speed_px_s?: number
  coherence?: number
  cover?: number
  cells?: [number, number, number, number][] // x, y (0-1), unit direction
}

// From the stored readings (backend/ventilation.py): fresh-air rate from how fast CO2 falls,
// and rooms whose changes show up here a few minutes later. Null until there is enough history.
export type Ventilation = {
  ach: { ach: number; r2: number; start: number; end: number; peak: number; outdoor: number } | null
  air_from: { room: string; lag_min: number; r: number; metric: string }[]
  outdoor_co2: number | null
  at: number | null
}

export type HubDevice = {
  id: string
  kind: string // "gas" | "aqi"
  room: string // room id
  ip: string | null
  online: boolean
  age: number
  localLevel: number | null
  sensorOk: boolean | null
  streamUrl: string | null
  streaming: number
  mode: string | null // gas node: "hub" or "fallback" (detecting plumes itself)
  camera: CameraInfo | null
  metrics: Record<string, number | string | null>
  rssi: number | null // Wi-Fi signal (dBm) the device reports
  fw: string | null // firmware version
}

// Recorded by this screen (the hub keeps no history): a room reaching Attention or Danger
export type HubEvent = {
  id: string
  roomId: string
  room: string
  key: string | null
  name: string
  unit: string
  level: 'attention' | 'danger'
  start: number
  end: number | null
  endReason: 'cleared' | 'offline' | null
  peak: number | null
}

export type HubLink = {
  mode: 'local' | 'cloud'
  connected: boolean
  hubSilentS: number | null // cloud: seconds since the hub's last report when that's too long
  cloudError: string | null
  home: string | null
  overall: Overall | null
  rooms: HubRoom[]
  devices: HubDevice[]
  events: HubEvent[]
  testAlarm: ((device: HubDevice, level: 0 | 1 | 2) => void) | null // null: only on the home network
  reref: (deviceId: string) => void
  hush: (roomId: string) => Promise<string | null> // error text or null
  unhush: (roomId: string) => Promise<string | null>
  setPrivacy: (deviceId: string, on: boolean) => Promise<string | null>
}

// The six cards on the room screen, in the design's order
export const CARDS: { key: string; name: string; detail: string; unit: string; color: string; decimals: number }[] = [
  { key: 'ch4_lel', name: 'Natural gas', detail: 'Methane · % of the lower explosive limit', unit: '% LEL', color: '#fdd107', decimals: 0 },
  { key: 'co', name: 'Carbon monoxide', detail: 'CO', unit: 'ppm', color: '#fd6c04', decimals: 0 },
  { key: 'co2', name: 'Stuffiness', detail: 'CO₂', unit: 'ppm', color: '#0166f4', decimals: 0 },
  { key: 'voc', name: 'Chemical fumes', detail: 'VOC index · 100 = your home’s usual', unit: '', color: '#6c3123', decimals: 0 },
  { key: 'nox', name: 'Combustion fumes', detail: 'NOₓ index · 1 = clean air', unit: '', color: '#720db6', decimals: 0 },
  { key: 'pm25', name: 'Fine particles', detail: 'PM2.5', unit: 'µg/m³', color: '#242225', decimals: 1 },
  // Not tiles of their own (the screens draw the six above): PM10 shows on the Fine particles
  // tile when it is the worse of the two, humidity next to the temperature
  { key: 'pm10', name: 'Coarse particles', detail: 'PM10', unit: 'µg/m³', color: '#242225', decimals: 0 },
  { key: 'rh', name: 'Humidity', detail: 'Relative humidity', unit: '%', color: '#0166f4', decimals: 0 },
]

// How a camera plume is named in History
const PLUME_CARD = { name: 'Gas plume (camera)', unit: '' }

const LEVELS = ['clear', 'fair', 'attention', 'danger']
const pretty = (s: string) => s.replace(/'/g, '’')

type RawMetric = { key: string; label: string; sub: string; unit: string; value: number | null; level: string; status_text: string; fill: number }
type RawRoom = { id: string; name: string; level: string; label: string; fill: number; worst_metric: string | null; stream_url: string | null; plume?: boolean; camera?: (CameraInfo & { device?: string }) | null; metrics: RawMetric[]; hush_s?: number; privacy?: boolean; icon?: string; code?: string | null; last_seen?: number | null; alert_since?: number | null; hush_at?: number | null; hush_by?: string | null; confirmed_by?: string | null; co_exposure?: number; ventilation?: Ventilation | null }
export type Overall = { level: Safety; label: string; headline: string; total_birds?: number; active_birds?: number; quiet_s?: number }
type RawState = { overall: Overall; rooms: RawRoom[] }
type RawDevice = { room: string; kind: string; ip: string | null; stream: string | null; streaming: number | null; local_level: number | null; sensor_ok?: boolean; mode?: string; camera?: CameraInfo | null; metrics: Record<string, number | string | null>; age_s: number; rssi?: number | null; fw?: string | null }

const STALE_S = 15 // same as the hub

function toCard(c: (typeof CARDS)[number], m: RawMetric | undefined): Metric {
  if (!m) return { ...c, value: null, display: 'n/a', level: 'unknown', status: 'No sensor', fill: 0 }
  const known = LEVELS.includes(m.level)
  const value = known ? m.value : null
  return {
    ...c,
    value,
    display: value == null ? 'n/a' : value.toFixed(c.decimals),
    level: known ? (m.level as Level) : 'unknown',
    status: m.status_text,
    fill: known ? Math.max(4, Math.min(100, m.fill * 100)) : 0,
  }
}

function toDevice(id: string, d: RawDevice, extraAge = 0): HubDevice {
  const age = d.age_s + extraAge
  return {
    id, kind: d.kind, room: d.room, ip: d.ip, online: age < STALE_S, age,
    localLevel: d.local_level, sensorOk: d.sensor_ok ?? null, streamUrl: d.stream,
    streaming: d.streaming ?? 0, mode: d.mode ?? null, camera: d.camera ?? null, metrics: d.metrics ?? {},
    rssi: d.rssi ?? null, fw: d.fw ?? null,
  }
}

function toRoom(r: RawRoom, devices: HubDevice[]): HubRoom {
  const mine = devices.filter((d) => d.room === r.id)
  const env = mine.find((d) => d.online && typeof d.metrics.temp === 'number')
  const level: Level = r.level === 'no_device' ? 'none' : r.level === 'offline' ? 'unknown' : (r.level as Level)
  return {
    id: r.id,
    name: pretty(r.name),
    level,
    label: r.level === 'no_device' ? 'No sensors yet' : r.label,
    fill: r.fill * 100,
    worst: r.worst_metric,
    streamUrl: CLOUD ? null : r.stream_url ? (r.stream_url.startsWith('/') ? `${HUB_URL}${r.stream_url}` : r.stream_url) : null,
    cameraNote: CLOUD && r.camera ? 'home' : null,
    plume: !!r.plume,
    camera: r.camera ?? null,
    metrics: level === 'none' ? [] : CARDS.map((c) => toCard(c, r.metrics.find((m) => m.key === c.key))),
    devices: mine,
    temp: env ? (env.metrics.temp as number) : null,
    humidity: env && typeof env.metrics.rh === 'number' ? env.metrics.rh : null,
    hushS: r.hush_s ?? 0,
    privacy: !!(r.privacy ?? r.camera?.privacy),
    cameraDevice: r.camera?.device ?? null,
    icon: r.icon ?? 'home',
    code: r.code ?? null,
    lastSeen: r.last_seen ?? null,
    alertSince: r.alert_since ?? null,
    hushAt: r.hush_at ?? null,
    hushBy: r.hush_by ?? null,
    confirmedBy: r.confirmed_by ?? null,
    coExposure: r.co_exposure ?? 0,
    airflow: r.camera?.airflow ?? null,
    ventilation: r.ventilation ?? null,
  }
}

// Rooms in the hub's order (the cloud keeps one row per room, in no order)
const ROOM_ORDER = ['main_bedroom', 'kids_bedroom', 'kitchen', 'utility_room']
const roomRank = (id: string) => (ROOM_ORDER.includes(id) ? ROOM_ORDER.indexOf(id) : ROOM_ORDER.length)

// ---- alert history, kept in this browser ----
const EVENTS_KEY = 'haven-events'

function loadEvents(): HubEvent[] {
  try {
    return JSON.parse(localStorage.getItem(EVENTS_KEY) ?? '[]')
  } catch {
    return []
  }
}

function saveEvents(events: HubEvent[]) {
  try {
    localStorage.setItem(EVENTS_KEY, JSON.stringify(events))
  } catch {
    /* private window or storage blocked: history lasts until reload */
  }
}

function trackEvents(prev: HubEvent[], rooms: HubRoom[], now: number): HubEvent[] {
  let changed = false
  const events = prev.map((e) => ({ ...e }))
  for (const room of rooms) {
    const open = events.find((e) => e.roomId === room.id && e.end == null)
    const alerting = room.level === 'attention' || room.level === 'danger'
    if (alerting) {
      const worst = room.metrics.find((m) => m.key === room.worst)
      const card = room.worst === 'plume' ? PLUME_CARD : CARDS.find((c) => c.key === room.worst)
      if (!open) {
        events.unshift({
          id: `${room.id}-${now}`, roomId: room.id, room: room.name, key: room.worst,
          name: card?.name ?? 'Air quality', unit: card?.unit ?? '', level: room.level as 'attention' | 'danger',
          start: now, end: null, endReason: null, peak: worst?.value ?? null,
        })
        changed = true
      } else {
        if (room.level === 'danger' && open.level !== 'danger') {
          // escalated: name the event after what made it dangerous
          Object.assign(open, { level: 'danger', key: room.worst, name: card?.name ?? open.name, unit: card?.unit ?? open.unit, peak: worst?.value ?? null })
          changed = true
        }
        const v = room.metrics.find((m) => m.key === open.key)?.value
        if (v != null && (open.peak == null || v > open.peak)) {
          open.peak = v
          changed = true
        }
      }
    } else if (open) {
      open.end = now
      open.endReason = room.level === 'unknown' ? 'offline' : 'cleared'
      changed = true
    }
  }
  return changed ? events.slice(0, 100) : prev
}

const HUB_URL = ((import.meta.env.VITE_HUB_URL as string | undefined) ?? window.location.origin).replace(/\/$/, '')

export const hubHref = (path: string) => `${HUB_URL}${path}`

export async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${HUB_URL}${path}`, { signal: AbortSignal.timeout(2500), cache: 'no-store' })
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

export async function hubCall(method: string, path: string, body?: unknown): Promise<string | null> {
  try {
    const r = await fetch(`${HUB_URL}${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000),
    })
    if (r.ok) return null
    const j = await r.json().catch(() => ({}))
    return (j as { error?: string }).error ?? `hub said ${r.status}`
  } catch {
    return 'The hub did not answer'
  }
}

// Local source: poll the hub
function useLocalSource(enabled: boolean) {
  const [data, setData] = useState<{ state: RawState; devices: HubDevice[] } | null>(null)
  const [connected, setConnected] = useState(false)
  const failures = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let stop = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const [state, raw] = await Promise.all([getJson<RawState>('/api/state'), getJson<Record<string, RawDevice>>('/api/devices')])
        failures.current = 0
        setData({ state, devices: Object.entries(raw).map(([id, d]) => toDevice(id, d)) })
        setConnected(true)
      } catch {
        if (++failures.current >= 3) setConnected(false)
      }
      if (!stop) timer = window.setTimeout(tick, 1000)
    }
    tick()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [enabled])
  return { data, connected }
}

export function useHubConnection(enabled = true): HubLink {
  const local = useLocalSource(enabled && !CLOUD)
  const { session } = useSession()
  const cloud = useCloudData(enabled && CLOUD ? session : null)
  const [events, setEvents] = useState<HubEvent[]>(loadEvents)
  const [, setTick] = useState(0)

  // cloud: re-check the hub's silence even when no update arrives
  useEffect(() => {
    if (!CLOUD) return
    const t = window.setInterval(() => setTick((n) => n + 1), 5000)
    return () => window.clearInterval(t)
  }, [])

  let data: { state: RawState; devices: HubDevice[] } | null = local.data
  let connected = local.connected
  let hubSilentS: number | null = null
  if (CLOUD) {
    const r = cloud.rows
    const silent = r.updatedAt ? Date.now() / 1000 - r.updatedAt : Infinity
    const rooms = (r.rooms as RawRoom[]).slice().sort((a, b) => roomRank(a.id) - roomRank(b.id) || a.id.localeCompare(b.id))
    data = r.overall
      ? {
          state: { overall: r.overall as RawState['overall'], rooms },
          devices: Object.entries(r.devices as Record<string, RawDevice>).map(([id, d]) => toDevice(id, d, Math.max(0, silent))),
        }
      : null
    connected = !!r.overall && silent < HUB_SILENT_S
    hubSilentS = r.overall && silent >= HUB_SILENT_S ? silent : null
  }

  const rooms = data ? data.state.rooms.map((r) => toRoom(r, data!.devices)) : []

  useEffect(() => {
    if (!connected || !rooms.length) return
    setEvents((prev) => {
      const next = trackEvents(prev, rooms, Date.now() / 1000)
      if (next !== prev) saveEvents(next)
      return next
    })
    // rooms is rebuilt from data on every render; data is what changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, connected])

  const home = cloud.rows.home
  return {
    mode: CLOUD ? 'cloud' : 'local',
    connected,
    hubSilentS,
    cloudError: CLOUD ? cloud.error : null,
    home,
    overall: data ? { ...data.state.overall, headline: pretty(data.state.overall.headline) } : null,
    rooms,
    devices: data?.devices ?? [],
    events,
    // Bench test on the gas node itself (forces at least this level for 30 s): needs the node's own address
    testAlarm: CLOUD ? null : (d, level) => {
      if (d.ip) fetch(`http://${d.ip}/alarm?level=${level}`, { mode: 'no-cors' }).catch(() => {})
    },
    // Hub BOS: learn the still scene again (after moving the camera or furniture)
    reref: (id) => {
      if (CLOUD) sendCommand(home, 'reref', id)
      else fetch(`${HUB_URL}/api/reref/${encodeURIComponent(id)}`, { method: 'POST' }).catch(() => {})
    },
    hush: (roomId) => (CLOUD ? sendCommand(home, 'hush', roomId)
      : hubCall('POST', `/api/hush/${encodeURIComponent(roomId)}`, { by: 'hub screen' })),
    unhush: (roomId) => (CLOUD ? sendCommand(home, 'unhush', roomId)
      : hubCall('DELETE', `/api/hush/${encodeURIComponent(roomId)}`)),
    setPrivacy: (deviceId, on) => (CLOUD ? sendCommand(home, 'privacy', deviceId, { on })
      : hubCall('POST', `/api/privacy/${encodeURIComponent(deviceId)}`, { on })),
  }
}

// ---- formatting helpers ----
export const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase()

export const dayLabel = (t: number) => {
  const d = new Date(t * 1000)
  return d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
}

export const ago = (s: number) => (s < 5 ? 'now' : s < 60 ? `${Math.round(s)} sec ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`)

export const duration = (s: number) => (s < 60 ? `${Math.round(s)} sec` : `${Math.round(s / 60)} min`)

export const minSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
