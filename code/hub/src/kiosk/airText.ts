import type { HubRoom } from '../hub'
import { timeOf } from './ui'

// Plain-language lines about how air moves in a room (fresh air = from how fast CO₂ fell), from measured data only (camera airflow
// and the hub's CO2 / particle analysis). Nothing measured: no lines.

const WHAT: Record<string, string> = { co2: 'CO₂', pm25: 'particles', voc: 'fumes' }

export type AirLine = { label: string; text: string }

export function airLines(room: HubRoom, rooms: HubRoom[]): AirLine[] {
  const out: AirLine[] = []
  const a = room.airflow
  if (a?.active && a.words) out.push({ label: 'In view', text: `Air ${a.words}` })
  const v = room.ventilation
  if (v?.ach) {
    const n = v.ach.ach
    out.push({ label: 'Fresh air', text: `${n < 1 ? n.toFixed(2) : n.toFixed(1)} air changes per hour · ${timeOf(v.ach.end)}` })
  }
  for (const f of v?.air_from ?? []) {
    const name = rooms.find((r) => r.id === f.room)?.name ?? f.room
    out.push({ label: 'Air from', text: `${name} · about ${f.lag_min} min later (${WHAT[f.metric] ?? f.metric})` })
  }
  return out
}
