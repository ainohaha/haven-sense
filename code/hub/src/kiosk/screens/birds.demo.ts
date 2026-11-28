import { api, type Bird, type BirdSensor, type Discovered, type SelfTestRecord } from '../api'

// ?demo data for the Birds screens (Figma 13:693, 13:851, 17:1351, 23:1596 to 23:1757, 24:1706 to 24:1946).
// Extra demo params, all optional:
//   &state=due        the utility room's Bird is due for calibration (24:1946) instead of weak (13:851)
//   &dialog=remove | selftest | selftest-done | rename    open that dialog on the bird screen
//   &step=2 | 3       open Add a Bird on that step
//   &clip=1           show "Record test clip" (needs a camera node, so never on demo data otherwise)

const q = new URLSearchParams(window.location.search)
export const DEMO_STATE = q.get('state')
export const DEMO_DIALOG = q.get('dialog')
export const DEMO_STEP = Number(q.get('step')) || 1
export const DEMO_CLIP = q.has('clip')

/** The source the screens read from: the hub, or the demo store below */
export type BirdsSource = Pick<typeof api, 'birds' | 'discover' | 'addBird' | 'renameRoom' | 'removeBird' | 'selftest' | 'calibrate'>

const SENSORS: [string, string, string][] = [
  ['ch4_lel', 'Methane', 'CH₄'],
  ['co', 'Carbon monoxide', 'CO'],
  ['co2', 'Stuffiness', 'CO₂'],
  ['voc', 'Chemical fumes', 'VOC'],
  ['nox', 'Combustion fumes', 'NOx'],
  ['pm25', 'Fine particles', 'PM2.5'],
]
const ICONS = ['home', 'bed', 'bear', 'kitchen', 'utility', 'bath', 'desk', 'car', 'door', 'stairs', 'plant', 'sofa']

const year = new Date().getFullYear()
const at = (m: number, d: number, h = 12, min = 0) => new Date(year, m, d, h, min).getTime() / 1000
const OCT12 = at(9, 12, 10)
const MAY2 = at(4, 2, 10)
const INSTALLED = new Date(2026, 2, 3, 12).getTime() / 1000

function yesterdayAt(h: number, m: number) {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  d.setHours(h, m, 0, 0)
  return d.getTime() / 1000
}

/** The latest Tuesday 9:15 AM before now, and the Monday 11:03 PM before it */
function lastOutage(): [number, number] {
  const end = new Date()
  end.setHours(9, 15, 0, 0)
  while (end.getDay() !== 2 || end.getTime() > Date.now()) end.setDate(end.getDate() - 1)
  const start = new Date(end)
  start.setDate(end.getDate() - 1)
  start.setHours(23, 3, 0, 0)
  return [start.getTime() / 1000, end.getTime() / 1000]
}

function sensors(due: string[] = []): BirdSensor[] {
  return SENSORS.map(([key, label, chem]) => ({
    key, label, chem, device: key === 'ch4_lel' || key === 'co' ? 'node-demo' : 'aqi-demo',
    calibrated: due.includes(key) ? MAY2 : OCT12, due: due.includes(key),
  }))
}

function bird(room: string, name: string, icon: string, code: string, rssi: number, extra: Partial<Bird> = {}): Bird {
  const bars = rssi > -60 ? 4 : rssi > -67 ? 3 : rssi > -75 ? 2 : 1
  return {
    room, name, icon, code, status: bars <= 1 ? 'weak' : 'online',
    devices: [
      { id: `node-${code.toLowerCase()}`, kind: 'gas', online: true, ip: '192.168.1.40', rssi, fw: '1.8.2', last_seen: Date.now() / 1000 },
      { id: `aqi-${code.toLowerCase()}`, kind: 'aqi', online: true, ip: '192.168.1.41', rssi, fw: '1.8.2', last_seen: Date.now() / 1000 },
    ],
    rssi, bars, battery: ({ main_bedroom: 96, kids_bedroom: 88, kitchen: 92, utility_room: 64 } as Record<string, number>)[room] ?? null,
    firmware: '1.8.2', installed: INSTALLED, last_offline: null,
    last_selftest: yesterdayAt(10, 0), selftest: {}, sensors: sensors(), ...extra,
  }
}

function initial(): Bird[] {
  const due = DEMO_STATE === 'due'
  return [
    bird('main_bedroom', 'Main bedroom', 'bed', 'MB-01', -52),
    bird('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', -64),
    bird('kitchen', 'Kitchen', 'kitchen', 'KT-01', -55),
    due
      ? bird('utility_room', 'Utility room', 'utility', 'UT-01', -52, { status: 'calibration_due', sensors: sensors(['voc']) })
      : bird('utility_room', 'Utility room', 'utility', 'UT-01', -78, { last_offline: lastOutage(), sensors: sensors(['voc']) }),
  ]
}

let birds = initial()
const found: (Discovered & { name?: string })[] = [
  { id: 'node-lr01', kind: 'gas', rssi: -50, seen_s: 2, posted_room: 'living_room', name: 'Canary LR-01' },
  { id: 'aqi-lr01', kind: 'aqi', rssi: -52, seen_s: 2, posted_room: 'living_room', name: 'Canary LR-01' },
]

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'room'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const demoBirds: BirdsSource = {
  birds: async () => ({ birds: birds.map((b) => ({ ...b })), icons: ICONS }),
  discover: async () => ({ found: found.filter((f) => !birds.some((b) => b.devices.some((d) => d.id === f.id))) }),
  addBird: async (devices, name, icon) => {
    const room = slug(name)
    const words = name.split(/\s+/).filter(Boolean)
    const code = `${((words[0]?.[0] ?? 'R') + (words[1]?.[0] ?? words[0]?.[1] ?? 'M')).toUpperCase()}-01`
    const b = bird(room, name, icon, code, -50, { last_selftest: null })
    b.devices = devices.map((id) => ({ id, kind: id.startsWith('aqi') ? 'aqi' : 'gas', online: true, ip: null, rssi: -50, fw: '1.8.2', last_seen: Date.now() / 1000 }))
    b.installed = Date.now() / 1000
    b.sensors = sensors().map((s) => ({ ...s, calibrated: b.installed }))
    birds = [...birds.filter((x) => x.room !== room), b]
    return null
  },
  renameRoom: async (room, name, icon) => {
    birds = birds.map((b) => (b.room === room ? { ...b, name, icon: icon ?? b.icon } : b))
    return null
  },
  removeBird: async (room) => {
    birds = birds.filter((b) => b.room !== room)
    return null
  },
  selftest: async (room) => {
    await wait(300)
    const b = birds.find((x) => x.room === room)
    if (!b) return null
    const results = b.sensors.map((s) => ({ key: s.key, label: s.label, result: s.due ? ('needs_calibration' as const) : ('passed' as const) }))
    const rec: SelfTestRecord = { ts: Date.now() / 1000, results, passed: results.filter((r) => r.result === 'passed').length, total: results.length }
    birds = birds.map((x) => (x.room === room ? { ...x, selftest: rec, last_selftest: rec.ts } : x))
    return rec
  },
  calibrate: async (room, metrics) => {
    const now = Date.now() / 1000
    birds = birds.map((b) => {
      if (b.room !== room) return b
      const s = b.sensors.map((x) => (!metrics || metrics.includes(x.key) ? { ...x, calibrated: now, due: false } : x))
      const due = s.some((x) => x.due)
      return { ...b, sensors: s, status: b.status === 'calibration_due' && !due ? 'online' : b.status }
    })
    return null
  },
}
