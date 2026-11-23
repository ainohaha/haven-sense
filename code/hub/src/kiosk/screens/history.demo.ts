import { STATUS, type FilterKey, type Row } from './historyLog'

// ?demo&screen=history: the design's example log (Figma 3:2), on the design's day (Tue, Nov 8).
// The % LEL readings are the design's example copy: the real hub reports methane as a ratio
// to the clean-air baseline, so live rows never show LEL.
// Extra demo params: hfilter=pm25 (filter), range=24|168|720, export=1 (open the export dialog).
// ?demo=empty gives an empty log (Figma 17:1152: demo=empty,screen=history,hfilter=pm25,range=24).

const params = new URLSearchParams(window.location.search)

/** "Now" in the demo: Tue, Nov 8 2022, 3:38 PM (Nov 8 is a Tuesday in 2022) */
export const DEMO_NOW = new Date(2022, 10, 8, 15, 38).getTime()

const at = (dayOffset: number, h: number, m: number) => new Date(2022, 10, 8 + dayOffset, h, m).getTime() / 1000

type R = [number, Row['type'], Row['filter'], string, string, string | null, Row['status']]
const ROWS: R[] = [
  [at(0, 15, 21), 'reading', 'ch4_ratio', 'Methane back to normal', '0% LEL · Kitchen', 'Kitchen', STATUS.clear],
  [at(0, 15, 6), 'action', 'actions', 'Alarm silenced', 'On Haven Hub · Kitchen', 'Kitchen', STATUS.action],
  [at(0, 15, 3), 'action', 'actions', 'Alert acknowledged', 'Haven app · iPhone', null, STATUS.action],
  [at(0, 15, 1), 'reading', 'ch4_ratio', 'Methane peaked', '38% LEL · Kitchen', 'Kitchen', STATUS.danger],
  [at(0, 14, 58), 'reading', 'ch4_ratio', 'Methane reached danger level', '24% LEL · Kitchen', 'Kitchen', STATUS.danger],
  [at(0, 14, 56), 'reading', 'ch4_ratio', 'Methane rising', '8% LEL · Kitchen', 'Kitchen', STATUS.fair],
  [at(0, 11, 58), 'reading', 'co', 'Carbon monoxide back to normal', '2 ppm · Utility room', 'Utility room', STATUS.clear],
  [at(0, 11, 42), 'reading', 'co', 'Carbon monoxide rising', '18 ppm · Utility room', 'Utility room', STATUS.fair],
  [at(0, 7, 10), 'reading', 'pm25', 'Fine particles elevated', '41 µg/m³ · Kitchen', 'Kitchen', STATUS.attention],
  [at(-1, 22, 15), 'reading', 'co2', 'Stuffiness elevated', '1,240 ppm · Kid’s bedroom', 'Kid’s bedroom', STATUS.attention],
  [at(-1, 20, 0), 'action', 'actions', 'Quiet hours turned on', 'Haven app · iPhone', null, STATUS.action],
]

export const DEMO_ROWS: Row[] = ROWS.map(([ts, type, filter, title, detail, room, status], i) => ({ id: `demo-${i}`, ts, type, filter, title, detail, room, status }))

const FILTERS: FilterKey[] = ['all', 'ch4_ratio', 'co', 'co2', 'voc', 'nox', 'pm25', 'actions']
const f = params.get('hfilter') as FilterKey | null
export const DEMO_FILTER: FilterKey = f && FILTERS.includes(f) ? f : 'all'
const r = Number(params.get('range'))
export const DEMO_RANGE = [24, 168, 720].includes(r) ? r : 168
export const DEMO_EXPORT = params.has('export')
export const DEMO_EMAIL = 'technician@example.com'
