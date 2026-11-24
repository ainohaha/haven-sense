import type { HubRoom } from '../../hub'
import type { Series } from '../../kiosk/api'
import { demoSeries } from '../../kiosk/screens/room.demo'
import type { Thresholds } from '../../kiosk/screens/sensorMeta'

// ?demo data for the phone's Room and Sensor screens (no hub, no cloud).
//   Room 29:2758               ?demo=clear&screen=room                (Kid's bedroom, methane Danger)
//   Sensor chart 29:2865       ?demo=clear&screen=sensor              (methane, 1 hour)
//   Full screen 71:3911        ?demo=clear&screen=sensorFull          (landscape, 852 x 393)
//   Offline room               ?demo=offline&screen=room&room=utility_room
//   Camera states              &camera=home (cloud build: picture only at home) or &camera=privacy
// The design draws methane in % LEL; the real sensor gives a ratio to the clean-air baseline,
// so the % LEL numbers only ever appear here.

export const DEMO_PHOTO = '/haven/room-x-kids-bedroom.jpg'

/** The design's room: Kid's bedroom with methane at 24 % LEL */
export const DESIGN_ROOM = 'kids_bedroom'

/** Today at h:m (local), in unix seconds */
function today(h: number, m: number) {
  const d = new Date()
  d.setHours(h, m, 0, 0)
  return d.getTime() / 1000
}

/** What a methane tile and the methane header show in the design */
export const DESIGN_METHANE = { value: 24, display: '24', unit: '% LEL', band: 'danger' as const, status: 'Danger' }

const CAMERA = new URLSearchParams(window.location.search).get('camera')

/** The room as the design draws it (the scenario's own room for any other room) */
export function demoRoom(room: HubRoom | undefined): HubRoom | undefined {
  if (room && CAMERA === 'home') room = { ...room, streamUrl: null, cameraNote: 'home' }
  if (room && CAMERA === 'privacy') room = { ...room, privacy: true, cameraDevice: 'node-demo' }
  if (!room || room.id !== DESIGN_ROOM || room.level === 'unknown') return room
  return {
    ...room,
    level: 'danger',
    worst: 'ch4_ratio',
    temp: 26.4,
    humidity: 40,
    metrics: room.metrics.map((m) =>
      m.key === 'ch4_ratio'
        ? { ...m, value: DESIGN_METHANE.value, display: DESIGN_METHANE.display, unit: DESIGN_METHANE.unit, level: 'danger', status: 'Danger' }
        : m,
    ),
  }
}

/** The design's methane numbers are % LEL: is this the screen that shows them? */
export const isDesignMethane = (demo: boolean, room: string, metric: string) => demo && room === DESIGN_ROOM && metric === 'ch4_ratio'

// ---------------------------------------------------------------- series

type Key = [minutesAgo: number, value: number]

/** The reading line of 29:2865, read back from the design's path (minutes ago, % LEL) */
const LEL_KEYS: Key[] = [
  [60, 0], [30, 0], [26.7, 0.16], [22.5, 0.5], [20, 1], [15, 3], [10, 7], [7, 12], [4, 18], [2, 21], [0, 24],
]

export const LEL_THRESHOLDS: Thresholds = { fair: 1, elevated: 10, danger: 20 }
export const LEL_AXIS = { lo: 0, hi: 50, step: 25 }
export const LEL_END = () => today(15, 1) // "Live 3:01 PM"

/** Monotone cubic (Fritsch-Carlson) through the keyframes: smooth, never overshoots */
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
  return (ago: number) => {
    const x = -ago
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

export type DemoSeries = Series & { since: number; until: number; live: number | null }

/** The design's methane line (% LEL) for any range: quiet at zero before the leak started */
function lelSeries(hours: number, buckets = 180): DemoSeries {
  const until = LEL_END()
  const since = until - hours * 3600
  const at = curve(LEL_KEYS)
  const width = (hours * 3600) / buckets
  const points: [number, number | null][] = []
  for (let i = 0; i < buckets; i++) {
    const t = since + (i + 0.5) * width
    points.push([t, +Math.max(0, at((until - t) / 60)).toFixed(3)])
  }
  points.push([until, DESIGN_METHANE.value])
  return { points, gaps: [], count: buckets, unit: DESIGN_METHANE.unit, thresholds: LEL_THRESHOLDS, since, until, live: DESIGN_METHANE.value }
}

/** Series for the Sensor screen under ?demo */
export function phoneDemoSeries(roomId: string, metric: string, hours: number, room: HubRoom | undefined, design: boolean): DemoSeries {
  if (design) return lelSeries(hours)
  const s = demoSeries(roomId, metric, hours, room)
  return { ...s, since: s.end - hours * 3600, until: s.end, live: room?.level === 'unknown' ? null : s.now }
}
