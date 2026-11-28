import { CARDS, type HubLink, type HubRoom, type Level, type Metric, type Overall } from '../hub'

// ?demo=<scenario>: the design's example data, to check each screen against Figma without a hub.
//   home: clear attention danger two offline wifi night saver
//   alerts: gas co silenced normal
// Add &screen=room&room=kids_bedroom (or sensor&metric=co2) to open another screen on that data.

const params = new URLSearchParams(window.location.search)
export const DEMO: string | null = params.has('demo') ? params.get('demo') || 'clear' : null
export const DEMO_SCREEN = params.get('screen')
export const DEMO_ROOM = params.get('room')
export const DEMO_METRIC = params.get('metric')

type V = Partial<Record<string, number>>
const CLEAN: V = { ch4_lel: 0, co: 0, co2: 618, voc: 20, nox: 2, pm25: 6 }

function metric(key: string, v: number | undefined, level: Level): Metric {
  const c = CARDS.find((x) => x.key === key)!
  return {
    ...c, value: v ?? null, display: v == null ? 'n/a' : v.toFixed(c.decimals), level,
    status: level === 'attention' ? 'Elevated' : level === 'danger' ? 'Danger' : level === 'unknown' ? 'Offline' : level === 'fair' ? 'Fair' : 'Clear', fill: 10,
  }
}

function room(id: string, name: string, icon: string, code: string, level: Level, worst: string | null = null, values: V = {}, extra: Partial<HubRoom> = {}): HubRoom {
  const vals = { ...CLEAN, ...values }
  const now = Date.now() / 1000
  return {
    id, name, icon, code, level,
    label: level === 'danger' ? 'Danger' : level === 'attention' ? 'Needs attention' : level === 'unknown' ? 'Offline' : 'Clear',
    fill: 10, worst, streamUrl: null, plume: false, camera: null,
    metrics: CARDS.map((c) => metric(c.key, level === 'unknown' ? undefined : vals[c.key], level === 'unknown' ? 'unknown' : c.key === worst ? level : 'clear')),
    devices: [], temp: level === 'unknown' ? null : 26.4, humidity: level === 'unknown' ? null : 40, hushS: 0, privacy: false,
    cameraDevice: null, cameraNote: null, lastSeen: level === 'unknown' ? now - 3600 : now, alertSince: level === 'danger' || level === 'attention' ? now - 240 : null,
    hushAt: null, hushBy: null, confirmedBy: worst === 'plume' ? 'ch4_lel' : null, coExposure: 0, airflow: null, ventilation: null, ...extra,
  }
}

const base = () => [
  room('main_bedroom', 'Main bedroom', 'bed', 'MB-01', 'clear'),
  room('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', 'clear'),
  room('kitchen', 'Kitchen', 'kitchen', 'KT-01', 'clear'),
  room('utility_room', 'Utility room', 'utility', 'UT-01', 'clear'),
]

function scenario(name: string): { rooms: HubRoom[]; overall: Overall } {
  const rooms = base()
  const set = (i: number, r: HubRoom) => (rooms[i] = r)
  let level: Overall['level'] = 'clear'
  let quiet = 0
  switch (name) {
    case 'attention':
      set(1, room('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', 'attention', 'co2', { co2: 1240 }))
      level = 'attention'
      break
    case 'danger':
      set(1, room('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', 'danger', 'plume', { ch4_lel: 24 }))
      level = 'danger'
      break
    case 'two':
      set(1, room('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', 'danger', 'plume', { ch4_lel: 24 }))
      set(2, room('kitchen', 'Kitchen', 'kitchen', 'KT-01', 'attention', 'co', { co: 42 }))
      level = 'danger'
      break
    case 'offline':
      set(3, room('utility_room', 'Utility room', 'utility', 'UT-01', 'unknown'))
      break
    case 'night':
      quiet = 8 * 3600
      break
    case 'gas':
      set(2, room('kitchen', 'Kitchen', 'kitchen', 'KT-01', 'danger', 'plume', { ch4_lel: 24 }))
      level = 'danger'
      break
    case 'co':
      set(3, room('utility_room', 'Utility room', 'utility', 'UT-01', 'danger', 'co', { co: 120 }, { confirmedBy: 'co_exposure' }))
      level = 'danger'
      break
    case 'silenced':
      set(2, room('kitchen', 'Kitchen', 'kitchen', 'KT-01', 'danger', 'plume', { ch4_lel: 31 }, { hushS: 240, hushAt: Date.now() / 1000 - 60, hushBy: 'hub screen' }))
      level = 'danger'
      break
  }
  const total = rooms.length
  const active = rooms.filter((r) => r.level !== 'unknown').length
  return {
    rooms,
    overall: { level, label: level === 'danger' ? 'GET OUT' : level === 'attention' ? 'Attention' : 'All clear', headline: '', total_birds: total, active_birds: active, quiet_s: quiet },
  }
}

export function demoLink(name: string): HubLink {
  const s = scenario(name)
  const noop = async () => null
  return {
    mode: 'local', connected: true, hubSilentS: null, cloudError: null, home: null,
    overall: s.overall, rooms: s.rooms, devices: [], events: [],
    testAlarm: null, reref: () => {}, hush: noop, unhush: noop, setPrivacy: noop,
  }
}

/** For ?demo=normal: the kitchen just cleared after a methane alert */
export const DEMO_NORMAL = { room: 'kitchen', gas: 'ch4_lel' as const }
