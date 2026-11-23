import { useCallback, useEffect, useRef, useState } from 'react'
import { getJson, hubCall, hubHref } from '../hub'

// The hub's endpoints for the screens beyond Home (backend/haven_hub.py): settings, local
// history (SQLite on the hub, so it works with no internet), birds and the hub's own Wi-Fi.

export type Settings = {
  rooms: { id: string; name: string; icon: string; code?: string }[]
  alerts: { volume: number; voice: boolean; quiet_hours: { on: boolean; start: string; end: string }; emergency_contact: string }
  display: { brightness: number; timeout_s: number; night_mode: boolean; screen_off_night: boolean }
  sharing: { gas_utility: boolean; utility_name: string; monthly_report: boolean; technician_access: boolean; live_feed_app: boolean }
  network: { keep_local: boolean }
  software: { auto_update: boolean }
  hub: { name: string; model: string; serial: string }
}

export type HubStatus = {
  wifi: { ssid: string | null; signal: number | null; connected: boolean }
  ip: string | null
  internet: boolean
  hostname: string
  cloud: { enabled: boolean; online: boolean }
  version: string
  name: string
  model: string
  serial: string
}

export type Series = {
  points: [number, number | null][]
  gaps: [number, number][]
  count: number
  unit: string
  thresholds: { fair: number; elevated: number; danger: number }
}

export type LogEvent = {
  id: number
  ts: number
  kind: string
  room: string | null
  room_name?: string
  level?: string
  previous?: string
  worst?: string | null
  by?: string
  value?: number
  [k: string]: unknown
}

export type BirdSensor = { key: string; label: string; chem: string; device: string | null; calibrated: number | null; due: boolean }
export type SelfTestResult = { key: string; label: string; result: 'passed' | 'no_reading' | 'warming' | 'needs_calibration' }
export type SelfTestRecord = { ts: number; results: SelfTestResult[]; passed: number; total: number }
export type Bird = {
  room: string
  name: string
  icon: string
  code: string | null
  status: 'online' | 'weak' | 'calibration_due' | 'offline'
  devices: { id: string; kind: string; online: boolean; ip: string | null; rssi: number | null; fw: string | null; last_seen: number | null }[]
  rssi: number | null
  bars: number | null
  battery: number | null
  firmware: string | null
  installed: number | null
  last_offline: [number, number] | null
  last_selftest: number | null
  selftest: SelfTestRecord | Record<string, never>
  sensors: BirdSensor[]
}
export type Discovered = { id: string; kind: string; rssi: number | null; seen_s: number; posted_room: string | null }

async function postJson<T>(path: string, body?: unknown): Promise<T | null> {
  try {
    const r = await fetch(hubHref(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(90000),
    })
    return r.ok ? ((await r.json()) as T) : null
  } catch {
    return null
  }
}

export const api = {
  settings: () => getJson<Settings>('/api/settings'),
  saveSettings: (changes: Partial<{ [K in keyof Settings]: Partial<Settings[K]> }>) => hubCall('POST', '/api/settings', changes),
  hub: () => getJson<HubStatus>('/api/hub'),
  history: (room: string, metric: string, hours: number, buckets = 180) =>
    getJson<Series>(`/api/history?room=${encodeURIComponent(room)}&metric=${encodeURIComponent(metric)}&hours=${hours}&buckets=${buckets}`),
  events: (hours: number) => getJson<{ events: LogEvent[] }>(`/api/events?hours=${hours}`).then((r) => r.events),
  birds: () => getJson<{ birds: Bird[]; icons: string[] }>('/api/birds'),
  discover: () => getJson<{ found: Discovered[] }>('/api/birds/discover'),
  addBird: (devices: string[], name: string, icon: string) => hubCall('POST', '/api/birds', { devices, name, icon }),
  renameRoom: (room: string, name: string, icon?: string) => hubCall('PATCH', `/api/rooms/${encodeURIComponent(room)}`, { name, icon }),
  removeBird: (room: string) => hubCall('DELETE', `/api/birds/${encodeURIComponent(room)}`),
  selftest: (room: string) => postJson<SelfTestRecord>(`/api/birds/${encodeURIComponent(room)}/selftest`),
  calibrate: (room: string, metrics?: string[]) => hubCall('POST', `/api/birds/${encodeURIComponent(room)}/calibrate`, { metrics }),
  emergency: (room: string | null) => hubCall('POST', '/api/emergency', { room, by: 'hub screen' }),
  restart: () => hubCall('POST', '/api/system/restart'),
}

// Poll an endpoint while mounted. Returns [data, reload].
export function usePoll<T>(load: () => Promise<T>, everyMs: number, deps: unknown[] = []): [T | null, () => void, boolean] {
  const [data, setData] = useState<T | null>(null)
  const [failed, setFailed] = useState(false)
  const loadRef = useRef(load)
  loadRef.current = load
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    let stop = false
    let t: number | undefined
    const tick = async () => {
      try {
        const v = await loadRef.current()
        if (!stop) {
          setData(v)
          setFailed(false)
        }
      } catch {
        if (!stop) setFailed(true)
      }
      if (!stop && everyMs > 0) t = window.setTimeout(tick, everyMs)
    }
    tick()
    return () => {
      stop = true
      window.clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everyMs, nonce, ...deps])
  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return [data, reload, failed]
}
