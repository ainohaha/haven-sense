import { useCallback, useState } from 'react'
import type { HubLink, HubRoom } from '../../hub'
import { BAND_TEXT, bandOfLevel, C } from '../../kiosk/screens/sensorMeta'
import { command, loadContacts, loadHelp, logHelp, saveContacts, type Contacts, type HelpStep } from '../data'

// Shared by Find the leak, Get help and Help on the way: the room in trouble, its live methane
// reading, this phone's Contacts, telling the hub once, and the design's example data for ?demo.

/** The room the flow is about: the route's room, else the worst alerting room */
export function flowRoom(link: HubLink, id: string | null): HubRoom | null {
  return (
    (id ? link.rooms.find((r) => r.id === id) : null) ??
    link.rooms.find((r) => r.level === 'danger') ??
    link.rooms.find((r) => r.level === 'attention') ??
    null
  )
}

/** Whether the room's bird is reporting (the gas node when the room lists its devices) */
export function birdOnline(r: HubRoom): boolean {
  const gas = r.devices.find((d) => d.kind === 'gas')
  if (gas) return gas.online
  return r.level !== 'unknown' && r.level !== 'none'
}

export type Reading = { text: string; status: string; color: string; name: string } | null

/** A live reading of the room ("1.24× baseline", "42 ppm") with its level; methane by default */
export function methane(r: HubRoom | null, key = 'ch4_ratio'): Reading {
  const m = r?.metrics.find((x) => x.key === key)
  if (!r || !m || m.value == null) return null
  const band = bandOfLevel(m.level)
  const unit = key === 'ch4_ratio' ? '× baseline' : m.unit ? ` ${m.unit}` : ''
  return { text: `${m.display}${unit}`, status: m.status || 'Clear', color: band ? BAND_TEXT[band] : C.secondary, name: m.name }
}

/** This phone's emergency numbers, kept in step with localStorage (Settings edits the same) */
export function useContacts(demo: boolean): [Contacts, (patch: Partial<Contacts>) => void] {
  const [c, setC] = useState<Contacts>(() => (demo ? DEMO_CONTACTS : loadContacts()))
  const update = useCallback(
    (patch: Partial<Contacts>) => {
      setC((prev) => {
        const next = { ...prev, ...patch }
        if (!demo) saveContacts(next)
        return next
      })
    },
    [demo],
  )
  return [c, update]
}

/** Tell the hub once per emergency so the household's other phones get a push */
export async function alertHubOnce(link: HubLink, room: string | null) {
  if (loadHelp().steps.some((s) => s.kind === 'hub_alerted')) return
  const err = await command(link, 'emergency', room ?? '')
  if (!err) logHelp(room, 'hub_alerted')
}

/** Record a call (Help on the way lists it), then tell the hub */
export function recordCall(link: HubLink, room: string | null, kind: HelpStep['kind'], demo: boolean) {
  if (demo) return
  logHelp(room, kind)
  void alertHubOnce(link, room)
}

/** Plain-text snapshot for the share sheet */
export function readingsText(r: HubRoom | null, address: string): string {
  const now = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const parts = ['Haven gas alert']
  if (r) {
    const m = methane(r)
    parts.push(`${r.name}: ${m ? `methane ${m.text} (${m.status})` : r.label}`)
  }
  if (address) parts.push(address)
  parts.push(`at ${now}`)
  return parts.join('. ') + '.'
}

// ---------------------------------------------------------------- ?demo (the design's examples)

export const DEMO_CONTACTS: Contacts = {
  address: '24 Maple Ave',
  gasName: 'Riverside Gas & Electric',
  gasPhone: '18005550100',
  electricName: 'Riverside Gas & Electric',
  electricPhone: '18005550101',
  contactName: 'Alex',
  contactPhone: '5555550123',
  technicianPhone: '18005550199',
  shareReadings: true,
}

/** Find the leak 1: "Canary KB-01 connected · 24% LEL" */
export const DEMO_CHIP = 'Canary KB-01 connected · 24% LEL'

export type TimelineRow = { color: string; title: string; detail: string; right?: string; rightColor?: string }

/** Help on the way: the UPDATES timeline as drawn */
export const DEMO_TIMELINE: TimelineRow[] = [
  { color: C.danger, title: '911 called', detail: '3:04 PM · Fire department dispatched', right: '6 min' },
  { color: C.elevated, title: 'Gas crew on the way', detail: '3:05 PM · Riverside Gas & Electric', right: '18 min' },
  { color: C.clear, title: 'Alex notified', detail: '3:05 PM · Calling you now' },
  { color: C.fair, title: 'Live readings shared', detail: '3:05 PM · 38% LEL · leak spot and photo' },
]
