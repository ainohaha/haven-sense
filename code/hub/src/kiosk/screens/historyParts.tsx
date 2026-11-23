import { useMemo, type ReactNode } from 'react'
import { api, usePoll, type LogEvent } from '../api'
import { DEMO } from '../demo'
import type { ScreenProps } from '../routes'
import { DEMO_NOW, DEMO_ROWS } from './history.demo'
import { toRows, type Row } from './historyLog'

// Shared by the History page and its export dialog.

/** Room names and device rooms, for events that only carry ids */
export function useLookups({ settings, link }: Pick<ScreenProps, 'settings' | 'link'>) {
  return useMemo(() => {
    const rooms: Record<string, string> = {}
    for (const r of link.rooms) rooms[r.id] = r.name
    for (const r of settings?.rooms ?? []) rooms[r.id] = r.name.replace(/'/g, '’')
    const devices: Record<string, string> = {}
    for (const d of link.devices) devices[d.id] = d.room
    return { rooms, devices }
  }, [settings, link.rooms, link.devices])
}

/** Rows for a time range: the hub's events, or the design's example log under ?demo */
export function useRows(props: Pick<ScreenProps, 'settings' | 'link' | 'demo'>, hours: number) {
  const { rooms, devices } = useLookups(props)
  const [events, , failed] = usePoll<LogEvent[]>(() => (props.demo ? Promise.resolve([]) : api.events(hours)), props.demo ? 0 : 15000, [hours, props.demo])
  const nowMs = props.demo ? DEMO_NOW : Date.now()
  const rows = useMemo<Row[] | null>(() => {
    if (props.demo) return DEMO === 'empty' ? [] : DEMO_ROWS.filter((r) => r.ts * 1000 >= DEMO_NOW - hours * 3600e3)
    return events ? toRows(events, rooms, devices) : null
  }, [props.demo, events, rooms, devices, hours])
  return { rows, failed: !props.demo && failed && !events, nowMs }
}

// Small caps caption of the filter column and the export dialog (Label/Caps: 11 px, faint)
export function Caption({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`text-[11px] leading-[14px] font-semibold tracking-[0.88px] whitespace-nowrap text-faint uppercase ${className}`}>{children}</p>
}

