// Simulated bird power, showing how the product is meant to work: each Canary bird runs on a
// battery and charges on its nest, and you lift it off the nest to find a leak (Find the leak).
// The current prototype birds are mains powered and report no battery, so the screens use these
// stand-in values until the hardware reports real ones.

export type Power = { pct: number; onNest: boolean; charging: boolean }

// The design's example levels for the four default rooms; any other room gets a stable value
const KNOWN: Record<string, number> = { main_bedroom: 96, kids_bedroom: 82, kitchen: 92, utility_room: 64 }

function stable(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return 64 + (h % 35) // 64-98 %
}

// ---- Find the leak marks its bird as off the nest for a while ----
const LEAK_KEY = 'haven-leak'
const OFF_NEST_S = 20 * 60

export function markOffNest(room: string) {
  try {
    localStorage.setItem(LEAK_KEY, JSON.stringify({ room, at: Date.now() / 1000 }))
  } catch {
    /* storage blocked: the bird just shows as on its nest */
  }
}

export function backOnNest() {
  try {
    localStorage.removeItem(LEAK_KEY)
  } catch {
    /* ignore */
  }
}

function offNestRoom(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(LEAK_KEY) ?? 'null') as { room: string; at: number } | null
    return v && Date.now() / 1000 - v.at < OFF_NEST_S ? v.room : null
  } catch {
    return null
  }
}

export function simPower(room: string): Power {
  const base = KNOWN[room] ?? stable(room)
  if (offNestRoom() === room) return { pct: Math.max(5, base - 14), onNest: false, charging: false }
  return { pct: base, onNest: true, charging: base < 100 }
}
