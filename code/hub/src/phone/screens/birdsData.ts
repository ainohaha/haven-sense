import { useMemo } from 'react'
import { CLOUD } from '../../cloud'
import type { HubDevice, HubLink } from '../../hub'
import { api } from '../../kiosk/api'
import { barsOf } from '../../kiosk/screens/birdParts'
import { useLoad } from '../data'
import { simPower, type Power } from '../../sim'
import { DEMO_BIRDS, DEMO_WIFI } from './birdsDemo'

// The phone's view of the Canary birds: one bird per room that has devices, from the live link
// (link.rooms / link.devices). Opened from the hub at home (?phone, not cloud) the hub's
// /api/birds and /api/hub add the last self-test, the signal and the hub's Wi-Fi name; the cloud
// has neither, so those stay empty there.

export type PhoneBird = {
  room: string
  name: string
  icon: string
  code: string | null
  online: boolean
  rssi: number | null // weakest live device, dBm
  bars: number | null // 1-4, null: no signal reading
  lastSeen: number | null // unix s
  lastSelftest: number | null
  selftest: { passed: number; total: number } | null
  power: Power // simulated battery and nest (src/sim.ts)
}

export type BirdExtra = { rssi: number | null; lastSelftest: number | null; selftest: { passed: number; total: number } | null }

/** The radio strength a device reported (HubDevice carries it once hub.ts passes rssi through) */
const rssiOf = (d: HubDevice) => {
  const v = (d as HubDevice & { rssi?: unknown }).rssi
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function birdsFrom(link: HubLink, extras: Map<string, BirdExtra> | null): PhoneBird[] {
  return link.rooms
    .filter((r) => r.level !== 'none')
    .map((r) => {
      const live = r.devices.filter((d) => d.online)
      const online = r.devices.length ? live.length > 0 : r.level !== 'unknown'
      const rssis = live.map(rssiOf).filter((v): v is number => v != null)
      const x = extras?.get(r.id)
      const rssi = online ? (x?.rssi ?? (rssis.length ? Math.min(...rssis) : null)) : null
      return {
        room: r.id, name: r.name, icon: r.icon, code: r.code, online, rssi, bars: barsOf(rssi),
        lastSeen: r.lastSeen, lastSelftest: x?.lastSelftest ?? null, selftest: x?.selftest ?? null, power: simPower(r.id),
      }
    })
}

/** Weak signal or offline: what the "needs attention" count and the orange lines mean */
export const needsAttention = (b: PhoneBird) => !b.online || (b.bars != null && b.bars <= 1)

/** Local only: what the hub's Birds screen knows beyond the live state */
export async function fetchBirdExtras(): Promise<Map<string, BirdExtra> | null> {
  if (CLOUD) return null
  const { birds } = await api.birds()
  return new Map(
    birds.map((b) => {
      const st = 'ts' in b.selftest ? { passed: b.selftest.passed, total: b.selftest.total } : null
      return [b.room, { rssi: b.rssi, lastSelftest: b.last_selftest, selftest: st }]
    }),
  )
}

/** Local only: the Wi-Fi network the hub is on ("Home-5G") */
export async function fetchHubWifi(): Promise<string | null> {
  if (CLOUD) return null
  const h = await api.hub()
  return h.wifi.connected ? h.wifi.ssid : null
}

/** The birds and the hub's Wi-Fi for the Birds tab; reloadExtras after a self-test */
export function useBirds(link: HubLink, demo: boolean) {
  const local = !demo && !CLOUD
  const [extras, , reloadExtras] = useLoad(() => (local ? fetchBirdExtras() : Promise.resolve(null)), local ? 15000 : 0, [local])
  const [hubWifi] = useLoad(() => (local ? fetchHubWifi() : Promise.resolve(null)), local ? 60000 : 0, [local])
  const wifi = demo ? DEMO_WIFI : hubWifi
  const offline = new Set(link.rooms.filter((r) => r.level === 'unknown').map((r) => r.id))
  const key = demo ? [...offline].join() : link.rooms.map((r) => `${r.id}:${r.name}:${r.code}:${r.icon}:${r.level}:${r.lastSeen}:${r.devices.map((d) => `${d.online}${rssiOf(d)}`).join()}`).join('|')
  const birds = useMemo(
    () => (demo ? DEMO_BIRDS.map((b) => (offline.has(b.room) ? { ...b, online: false, rssi: null, bars: null } : b)) : birdsFrom(link, extras)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [demo, key, extras],
  )
  return { birds, wifi, reloadExtras, extras }
}
