import type { PhoneBird } from './birdsData'

// ?demo&screen=birds and ?demo&screen=bird&room=<id>: the birds of Figma 31:3190 and 71:3748.
// The design's birds have a battery and a nest; the real ones are plugged in, so the battery
// figures and nest states are replaced by "Plugged in" and the signal.
// Extra demo param: sheet=add (Birds: how to add a bird), sheet=rename (Bird: rename sheet).

export const DEMO_BIRD_SHEET = new URLSearchParams(window.location.search).get('sheet')

function yesterdayAt(h: number, m: number) {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  d.setHours(h, m, 0, 0)
  return d.getTime() / 1000
}

const bird = (room: string, name: string, icon: string, code: string, rssi: number, pct: number, onNest = true): PhoneBird => ({
  room, name, icon, code, online: true, rssi, bars: rssi > -60 ? 4 : rssi > -67 ? 3 : rssi > -75 ? 2 : 1,
  lastSeen: Date.now() / 1000, lastSelftest: yesterdayAt(10, 0), selftest: { passed: 6, total: 6 },
  power: { pct, onNest, charging: onNest },
})

export const DEMO_BIRDS: PhoneBird[] = [
  bird('main_bedroom', 'Main bedroom', 'bed', 'MB-01', -52, 96),
  bird('kids_bedroom', 'Kid’s bedroom', 'bear', 'KB-01', -48, 82, false),
  bird('kitchen', 'Kitchen', 'kitchen', 'KT-01', -55, 92),
  bird('utility_room', 'Utility room', 'utility', 'UT-01', -78, 64),
]

export const DEMO_WIFI = 'Home-5G'
