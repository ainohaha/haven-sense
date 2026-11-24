import { useEffect, useRef, useState } from 'react'
import { CLOUD, sendCommand, supabase } from '../cloud'
import { hubCall, type HubLink } from '../hub'
import { api, type LogEvent, type Series } from '../kiosk/api'
import { FALLBACK_THRESHOLDS } from '../kiosk/screens/sensorMeta'

// Where the phone app gets everything beyond the live rooms (those come from useHubConnection):
//  - cloud build (VITE_SUPABASE_URL): Supabase, which the hub uploads to (readings, events),
//    and commands the hub picks up within ~2 s
//  - opened from the hub on the home network (?phone): the hub's own endpoints
// Same shapes either way, so the screens don't care.

const UNITS: Record<string, string> = { ch4_ratio: 'x baseline', co: 'ppm', co2: 'ppm', voc: '', nox: '', pm25: 'µg/m³' }
const PEAK = new Set(['co', 'ch4_ratio']) // a short spike must stay visible: keep the bucket's peak

/** One metric in one room over the last `hours`, bucketed like the hub's /api/history */
export async function fetchHistory(link: HubLink, room: string, metric: string, hours: number, buckets = 180): Promise<Series> {
  if (!CLOUD) return api.history(room, metric, hours, buckets)
  if (!supabase || !link.home) throw new Error('Not connected')
  const until = Date.now() / 1000
  const since = until - hours * 3600
  const { data, error } = await supabase.rpc('haven_history', {
    h: link.home, room, metric, since: new Date(since * 1000).toISOString(), until: new Date(until * 1000).toISOString(), buckets,
  })
  if (error) throw new Error(error.message)
  const width = (until - since) / buckets
  const rows = new Map<number, { avg_v: number; max_v: number; n: number }>()
  for (const r of (data ?? []) as { bucket: number; avg_v: number; max_v: number; n: number }[]) rows.set(r.bucket, r)
  const points: [number, number | null][] = []
  for (let i = 0; i < buckets; i++) {
    const r = rows.get(i)
    points.push([since + (i + 0.5) * width, r ? +(PEAK.has(metric) ? r.max_v : r.avg_v).toFixed(3) : null])
  }
  // stretches with no readings for 2+ minutes (bird offline), after the first reading
  const gaps: [number, number][] = []
  const gapMin = Math.max(3, Math.floor(120 / width))
  let start: number | null = null
  const seen = (i: number) => points.slice(0, i).some(([, v]) => v != null)
  points.forEach(([, v], i) => {
    if (v == null) {
      if (start == null) start = i
    } else {
      if (start != null && i - start >= gapMin && seen(start)) gaps.push([since + start * width, since + i * width])
      start = null
    }
  })
  if (start != null && buckets - start >= gapMin && seen(start)) gaps.push([since + start * width, until])
  const t = FALLBACK_THRESHOLDS[metric] ?? { fair: 0, elevated: 0, danger: 0 }
  return { points, gaps, count: [...rows.values()].reduce((a, r) => a + r.n, 0), unit: UNITS[metric] ?? '', thresholds: t }
}

/** The event log (newest first), in the hub's LogEvent shape */
export async function fetchEvents(link: HubLink, hours: number): Promise<LogEvent[]> {
  if (!CLOUD) return api.events(hours)
  if (!supabase || !link.home) throw new Error('Not connected')
  const since = new Date(Date.now() - hours * 3600e3).toISOString()
  const { data, error } = await supabase.from('events').select('id, ts, kind, room_id, data')
    .eq('home_id', link.home).gte('ts', since).order('ts', { ascending: false }).limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).map((e) => ({ ...(e.data as object), id: e.id, ts: Date.parse(e.ts) / 1000, kind: e.kind, room: e.room_id }) as LogEvent)
}

type Cmd = 'selftest' | 'rename' | 'emergency' | 'hush' | 'unhush' | 'privacy'

/** Ask the hub to do something (cloud: through the commands table). Returns an error text or null. */
export async function command(link: HubLink, kind: Cmd, target: string, args: Record<string, unknown> = {}): Promise<string | null> {
  if (CLOUD) return sendCommand(link.home, kind, target, args)
  switch (kind) {
    case 'selftest':
      return hubCall('POST', `/api/birds/${encodeURIComponent(target)}/selftest`)
    case 'rename':
      return hubCall('PATCH', `/api/rooms/${encodeURIComponent(target)}`, args)
    case 'emergency':
      return hubCall('POST', '/api/emergency', { room: target || null, by: 'phone' })
    case 'hush':
      return link.hush(target)
    case 'unhush':
      return link.unhush(target)
    case 'privacy':
      return link.setPrivacy(target, !!args.on)
  }
}

/** Poll a loader while mounted; [data, error, reload] */
export function useLoad<T>(load: () => Promise<T>, everyMs: number, deps: unknown[]): [T | null, string | null, () => void] {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const ref = useRef(load)
  ref.current = load
  useEffect(() => {
    let stop = false
    let t: number | undefined
    const tick = async () => {
      try {
        const v = await ref.current()
        if (!stop) {
          setData(v)
          setError(null)
        }
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e))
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
  return [data, error, () => setNonce((n) => n + 1)]
}

// ---- this phone's own emergency numbers (the hub doesn't know them): kept on the phone ----
export type Contacts = {
  address: string
  gasName: string
  gasPhone: string
  electricName: string
  electricPhone: string
  contactName: string
  contactPhone: string
  technicianPhone: string
  shareReadings: boolean
}
const CONTACTS_KEY = 'haven-contacts'
export const NO_CONTACTS: Contacts = {
  address: '', gasName: '', gasPhone: '', electricName: '', electricPhone: '', contactName: '', contactPhone: '', technicianPhone: '', shareReadings: true,
}
export function loadContacts(): Contacts {
  try {
    return { ...NO_CONTACTS, ...JSON.parse(localStorage.getItem(CONTACTS_KEY) ?? '{}') }
  } catch {
    return NO_CONTACTS
  }
}
export function saveContacts(c: Contacts) {
  try {
    localStorage.setItem(CONTACTS_KEY, JSON.stringify(c))
  } catch {
    /* storage blocked: kept until the app closes */
  }
}

// ---- what this phone did during an emergency (Help on the way): kept on the phone ----
export type HelpStep = { kind: 'called_911' | 'called_gas' | 'called_electric' | 'called_contact' | 'called_technician' | 'hub_alerted' | 'shared'; at: number }
const HELP_KEY = 'haven-help'
export function loadHelp(): { room: string | null; steps: HelpStep[] } {
  try {
    const v = JSON.parse(localStorage.getItem(HELP_KEY) ?? 'null')
    // an emergency older than 6 hours is over
    if (v && Date.now() / 1000 - (v.steps?.[0]?.at ?? 0) < 6 * 3600) return v
  } catch {
    /* ignore */
  }
  return { room: null, steps: [] }
}
export function logHelp(room: string | null, kind: HelpStep['kind']) {
  const cur = loadHelp()
  const next = { room: cur.room ?? room, steps: [...cur.steps, { kind, at: Date.now() / 1000 }] }
  try {
    localStorage.setItem(HELP_KEY, JSON.stringify(next))
  } catch {
    /* ignore */
  }
  return next
}
export function clearHelp() {
  try {
    localStorage.removeItem(HELP_KEY)
  } catch {
    /* ignore */
  }
}

/** tel: link with only the characters a dialer accepts */
export const tel = (n: string) => `tel:${n.replace(/[^\d+*#]/g, '')}`
