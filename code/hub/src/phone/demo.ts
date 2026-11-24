import type { HubLink, HubRoom } from '../hub'
import { demoLink } from '../kiosk/demo'

// ?demo=<scenario>&screen=<name>&room=<id>&metric=<key>: the phone design's example data.
//   scenarios: clear (29:2500), attention (112:4092), danger (112:4218), offline
//   screens: home room sensor sensorFull leak1 leak2 help helpOnWay history birds bird settings

const q = new URLSearchParams(window.location.search)
export const PHONE_DEMO: string | null = q.has('demo') ? q.get('demo') || 'clear' : null
export const DEMO_SCREEN = q.get('screen')
export const DEMO_ROOM = q.get('room') ?? 'kids_bedroom'
export const DEMO_METRIC = q.get('metric') ?? 'ch4_ratio'

function setMethane(r: HubRoom, value: number, level: 'attention' | 'danger'): HubRoom {
  return {
    ...r,
    level,
    label: level === 'danger' ? 'Danger' : 'Needs attention',
    worst: 'ch4_ratio',
    confirmedBy: level === 'danger' ? 'ch4_ratio' : null,
    metrics: r.metrics.map((m) =>
      m.key === 'ch4_ratio'
        ? { ...m, value, display: value.toFixed(2), level, status: level === 'danger' ? 'Danger' : 'Elevated' }
        : { ...m, level: m.value == null ? m.level : 'clear', status: m.value == null ? m.status : 'Clear' },
    ),
  }
}

export function phoneDemoLink(name: string): HubLink {
  const base = demoLink(name === 'attention' || name === 'danger' ? 'clear' : name)
  if (name !== 'attention' && name !== 'danger') return base
  const level = name === 'danger' ? 'danger' : 'attention'
  const rooms = base.rooms.map((r) => (r.id === 'kids_bedroom' ? setMethane(r, level === 'danger' ? 2.4 : 1.6, level) : r))
  return { ...base, rooms, overall: { ...base.overall!, level, label: level === 'danger' ? 'GET OUT' : 'Attention' } }
}
