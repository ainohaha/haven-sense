import type { HubRoom } from '../../hub'
import type { Series } from '../api'
import { FALLBACK_THRESHOLDS, meta } from './sensorMeta'

// ?demo data for the Room and Sensor screens (the Figma frames' example data, no hub).
//   Room 112:3204          ?demo=clear&screen=room&room=kids_bedroom
//   Room offline 112:2720  ?demo=clear&screen=room&room=kids_bedroom&offline=1
//   Methane 6:339          ?demo=clear&screen=sensor&room=kitchen&metric=ch4_ratio
//   Stuffiness 6:454       ?demo=clear&screen=sensor&room=kids_bedroom&metric=co2
//   Elevated 22:1406       ?demo=attention&screen=sensor&room=kids_bedroom&metric=co2
//   CO with a gap 22:1519  ?demo=clear&screen=sensor&room=utility_room&metric=co

const params = new URLSearchParams(window.location.search)
const FORCE_OFFLINE = params.has('offline')

export const DEMO_PHOTO = '/haven/room-x-kids-bedroom.jpg'

/** Today at h:m (local), in unix seconds */
function today(h: number, m: number) {
  const d = new Date()
  d.setHours(h, m, 0, 0)
  return d.getTime() / 1000
}

/** The room as the screens show it under ?demo (&offline=1: the bird-offline frame) */
export function demoRoom(room: HubRoom | undefined): HubRoom | undefined {
  if (!room || !FORCE_OFFLINE) return room
  return {
    ...room, level: 'unknown', label: 'Offline', temp: null, humidity: null, lastSeen: today(14, 14),
    metrics: room.metrics.map((m) => ({ ...m, value: null, display: 'n/a', level: 'unknown', status: 'Offline' })),
  }
}

// ---------------------------------------------------------------- series

type Key = [hoursAgo: number, value: number]

type Fixture = {
  end: number // the frame's "now"
  hours: number // the frame's time range
  keys: Key[] // keyframes, oldest first
  gaps?: [hoursAgo: number, hoursAgo: number][] // bird offline
  now: number // live value
  tip?: number // hours ago of the tapped point in the frame
}

/** Monotone cubic (Fritsch-Carlson) through the keyframes: smooth, no overshoot */
function curve(keys: Key[]) {
  const xs = keys.map((k) => -k[0])
  const ys = keys.map((k) => k[1])
  const n = xs.length
  const d = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i]))
  const m = xs.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2))
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * d[i]
      m[i + 1] = t * b * d[i]
    }
  }
  return (hoursAgo: number) => {
    const x = -hoursAgo
    if (x <= xs[0]) return ys[0]
    if (x >= xs[n - 1]) return ys[n - 1]
    let i = 0
    while (x > xs[i + 1]) i++
    const h = xs[i + 1] - xs[i]
    const t = (x - xs[i]) / h
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]
  }
}

/** 6:339 drew methane in % LEL; map it onto the hub's ratio so the bands are crossed at the same times */
function lelToRatio(p: number) {
  const pts: Key[] = [[0, 1.0], [1, 1.2], [10, 1.5], [20, 2.0], [40, 3.0]]
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, va] = pts[i]
    const [b, vb] = pts[i + 1]
    if (p <= b) return va + ((p - a) / (b - a)) * (vb - va)
  }
  return 3
}

const min = (m: number) => m / 60

function fixture(roomId: string, metric: string, room: HubRoom | undefined): Fixture | null {
  const level = room?.metrics.find((m) => m.key === metric)?.level
  if (roomId === 'kitchen' && metric === 'ch4_ratio' && level !== 'danger') {
    const lel: [number, number][] = [
      [60, 0], [43.4, 0], [42.6, 2.5], [41.8, 10], [40.6, 20], [39.1, 30], [37.4, 37.4], [36.9, 38], [36.2, 37.6],
      [34.4, 33], [30.3, 20], [26.4, 10], [24.6, 5.5], [23.3, 3.4], [21.3, 2.8], [19.6, 1.6], [17.8, 0.05], [16.5, 0], [0, 0],
    ]
    return { end: today(15, 38), hours: 1, keys: lel.map(([m, p]) => [min(m), lelToRatio(p)]), now: 1.0, tip: min(36.9) }
  }
  if (roomId === 'kids_bedroom' && metric === 'co2' && level === 'attention') {
    return {
      end: today(4, 2), hours: 6, now: 1240,
      keys: [[6, 1048], [5.2, 1092], [4.47, 1140], [3.8, 1170], [3.02, 1200], [1.88, 1220], [1.06, 1240], [0.54, 1230], [0.25, 1226], [0, 1240]],
    }
  }
  if (roomId === 'kids_bedroom' && metric === 'co2') {
    return {
      end: today(15, 38), hours: 24, now: 618,
      keys: [
        [24, 640], [22.6, 660], [22.2, 680], [21.6, 760], [21.2, 830], [20.6, 880], [19.9, 900], [19.4, 880], [18.7, 830],
        [18.05, 790], [17.5, 820], [16.6, 900], [15.6, 1000], [14.1, 1110], [12.9, 1185], [12.1, 1225], [11.0, 1245], [10.4, 1232],
        [10.0, 1222], [9.6, 1220], [9.3, 1190], [9.0, 1100], [8.36, 1000], [7.53, 800], [6.7, 690], [6.0, 640], [5.46, 615],
        [4.2, 600], [3.0, 612], [1.95, 640], [1.2, 618], [0.6, 622], [0.3, 610], [0.2, 608], [0, 618],
      ],
    }
  }
  if (roomId === 'utility_room' && metric === 'co') {
    return {
      end: today(15, 38), hours: 24, now: 2,
      keys: [
        [24, 2.2], [23.3, 2.3], [22.4, 3.0], [21.6, 2.2], [20.7, 2.4], [19.9, 3.0], [19.0, 2.3], [17.8, 2.2], [16.6, 2.3],
        [6.38, 3.1], [5.4, 2.3], [4.25, 2.4], [4.05, 6], [3.95, 18.4], [3.86, 6], [3.72, 2.6], [3.2, 2.3], [2.5, 3.0], [1.8, 2.3], [0.8, 2.2], [0, 2.2],
      ],
      gaps: [[16.58, 6.38]],
    }
  }
  return null
}

/** A series for any range: the frame's curve, or a quiet line around the room's live value */
export function demoSeries(roomId: string, metric: string, hours: number, room: HubRoom | undefined, buckets = 180): Series & { end: number; now: number | null; tipAt: number | null } {
  const f = fixture(roomId, metric, room)
  const live = room?.metrics.find((m) => m.key === metric)?.value ?? null
  const end = f?.end ?? Date.now() / 1000
  const base = live ?? (metric === 'co2' ? 620 : metric === 'ch4_ratio' ? 1 : 2)
  const amp = metric === 'ch4_ratio' ? 0.02 : Math.max(0.6, base * 0.04)
  const quiet = (h: number) => base + amp * (Math.sin(h * 0.9) * 0.6 + Math.sin(h * 0.23 + 1) * 0.4)
  const at = f ? curve(f.keys) : quiet
  const span = f ? f.keys[0][0] : Infinity
  const value = (h: number) => (h <= span ? at(h) : f ? f.keys[0][1] + amp * Math.sin((h - span) * 0.26) : quiet(h))
  const since = end - hours * 3600
  const width = (hours * 3600) / buckets
  const points: [number, number | null][] = []
  for (let i = 0; i < buckets; i++) {
    const t = since + (i + 0.5) * width
    const h = (end - t) / 3600
    const off = f?.gaps?.some(([a, b]) => h <= a && h >= b)
    points.push([t, off ? null : +value(h).toFixed(3)])
  }
  const gaps = (f?.gaps ?? [])
    .map(([a, b]) => [Math.max(since, end - a * 3600), end - b * 3600] as [number, number])
    .filter(([a, b]) => b > since && b > a)
  const tipAt = f?.tip != null && hours === f.hours ? end - f.tip * 3600 : null
  const m = meta(metric)
  return {
    points, gaps, count: buckets, unit: m.unit, thresholds: FALLBACK_THRESHOLDS[metric] ?? FALLBACK_THRESHOLDS.co,
    end, now: f ? f.now : live, tipAt,
  }
}

/** The frame's time range, as the first range shown */
export function demoHours(roomId: string, metric: string, room: HubRoom | undefined): number | null {
  return fixture(roomId, metric, room)?.hours ?? null
}
