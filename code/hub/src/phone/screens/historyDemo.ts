import { STATUS, type Row } from '../../kiosk/screens/historyLog'
import { DEMO_NOW } from '../../kiosk/screens/history.demo'

// ?demo&screen=history: the example log of Figma 31:3073, on the design's day (Tue, Nov 8 2022).
// The % LEL readings are the design's copy: the real hub reports methane as a ratio to the
// clean-air baseline, so live rows never show LEL.
// Extra demo params: hfilter=<FilterKey>, range=24|168|720 (shared with the hub screen's demo),
// sheet=filter opens the filter picker.

export { DEMO_FILTER, DEMO_NOW, DEMO_RANGE } from '../../kiosk/screens/history.demo'

export const DEMO_SHEET = new URLSearchParams(window.location.search).get('sheet')

const at = (dayOffset: number, h: number, m: number) => {
  const d = new Date(DEMO_NOW)
  d.setDate(d.getDate() + dayOffset)
  d.setHours(h, m, 0, 0)
  return d.getTime() / 1000
}

type R = [number, Row['type'], Row['filter'], string, string, string | null, Row['status']]
const ROWS: R[] = [
  [at(0, 15, 21), 'reading', 'ch4_ratio', 'Methane back to normal', '0% LEL · Kitchen', 'Kitchen', STATUS.clear],
  [at(0, 15, 6), 'action', 'actions', 'Alarm silenced', 'On Haven Hub · Kitchen', 'Kitchen', STATUS.action],
  [at(0, 15, 1), 'reading', 'ch4_ratio', 'Methane peaked', '38% LEL · Kitchen', 'Kitchen', STATUS.danger],
  [at(0, 14, 56), 'reading', 'ch4_ratio', 'Methane rising', '8% LEL · Kitchen', 'Kitchen', STATUS.fair],
  [at(0, 11, 42), 'reading', 'co', 'Carbon monoxide rising', '18 ppm · Utility room', 'Utility room', STATUS.fair],
  [at(0, 7, 10), 'reading', 'pm25', 'Fine particles elevated', '41 µg/m³ · Kitchen', 'Kitchen', STATUS.attention],
  [at(-1, 22, 15), 'reading', 'co2', 'Stuffiness elevated', '1,240 ppm · Kid’s bedroom', 'Kid’s bedroom', STATUS.attention],
  [at(-1, 20, 0), 'action', 'actions', 'Quiet hours turned on', 'Haven app · iPhone', null, STATUS.action],
  [at(-2, 10, 0), 'action', 'actions', 'Self-test passed', 'Kid’s bedroom', 'Kid’s bedroom', STATUS.action],
  [at(-3, 18, 40), 'reading', 'voc', 'Chemical fumes elevated', 'VOC index 260 · Kitchen', 'Kitchen', STATUS.attention],
  [at(-3, 19, 25), 'reading', 'voc', 'Chemical fumes back to normal', 'VOC index 95 · Kitchen', 'Kitchen', STATUS.clear],
]

export const DEMO_ROWS: Row[] = ROWS.sort((a, b) => b[0] - a[0]).map(([ts, type, filter, title, detail, room, status], i) => ({
  id: `demo-${i}`, ts, type, filter, title, detail, room, status,
}))
