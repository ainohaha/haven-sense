import type { HubRoom, Level } from '../../hub'

// What the Room tiles and the Sensor page say about each metric, plus the shared maths
// (bands, number formatting, trend, axis). Thresholds come from the hub (/api/history);
// FALLBACK_THRESHOLDS mirror backend METRICS for the first paint and for ?demo.

export type Band = 'clear' | 'fair' | 'elevated' | 'danger'
export type Thresholds = { fair: number; elevated: number; danger: number }

export type MetricMeta = {
  name: string
  chem: string // subtitle: "CO₂"
  unit: string // after the big value: "ppm"
  suffix: string // after a threshold / legend number: "" for CO₂ ("Elevated 1,000"), " ppm" for CO
  decimals: number
  floor: number // lowest value on the chart's y axis
  advice: { elevated: string; danger: string }
  tile: string // status colour of a Clear tile (the design tints each tile by its sensor)
}

// Methane is shown in % LEL. The hub estimates it from the sensor's ratio to the clean-air
// baseline (backend/haven_hub.py ch4_lel_from_ratio) until a calibrated sensor reports it.
export const META: Record<string, MetricMeta> = {
  ch4_lel: {
    name: 'Methane', chem: 'CH₄', unit: '% LEL', suffix: '%', decimals: 0, floor: 0, tile: '#896900',
    advice: { elevated: 'Check the stove and gas taps, then open a window.', danger: 'Leave the house and call your gas utility from outside.' },
  },
  co: {
    name: 'Carbon monoxide', chem: 'CO', unit: 'ppm', suffix: ' ppm', decimals: 0, floor: 0, tile: '#fd6c04',
    advice: { elevated: 'Turn off fuel-burning appliances and open a window.', danger: 'Get everyone outside to fresh air now.' },
  },
  co2: {
    name: 'Stuffiness', chem: 'CO₂', unit: 'ppm', suffix: '', decimals: 0, floor: 400, tile: '#3e9b65',
    advice: { elevated: 'Open the door or a window to let fresh air in.', danger: 'Open windows now and step out for some fresh air.' },
  },
  voc: {
    name: 'Chemical fumes', chem: 'VOC index', unit: 'index', suffix: '', decimals: 0, floor: 0, tile: '#6c3123',
    advice: { elevated: 'Open a window and close up paints, sprays or cleaners.', danger: 'Air the room out and leave it until the fumes clear.' },
  },
  nox: {
    name: 'Combustion fumes', chem: 'NOₓ index', unit: 'index', suffix: '', decimals: 0, floor: 0, tile: '#720db6',
    advice: { elevated: 'Run the extractor fan and open a window.', danger: 'Turn off the stove or heater and air the room out.' },
  },
  pm10: {
    name: 'Coarse particles', chem: 'PM10', unit: 'µg/m³', suffix: ' µg/m³', decimals: 0, floor: 0, tile: '#242225',
    advice: { elevated: 'Vacuum with a HEPA filter, and keep dusty work out of this room.', danger: 'Close windows if it is dusty or smoky outside, and run an air purifier.' },
  },
  rh: {
    name: 'Humidity', chem: 'Relative humidity', unit: '%', suffix: '%', decimals: 0, floor: 0, tile: '#0166f4',
    advice: { elevated: 'Run a dehumidifier or the extractor fan. Keep it below 60 %.', danger: 'Run a dehumidifier or the extractor fan. Keep it below 60 %.' },
  },
  pm25: {
    name: 'Fine particles', chem: 'PM2.5', unit: 'µg/m³', suffix: ' µg/m³', decimals: 0, floor: 0, tile: '#242225',
    advice: { elevated: 'Run the extractor fan or an air purifier.', danger: 'Close windows if it is smoky outside, and run an air purifier.' },
  },
}

export const ORDER = ['ch4_lel', 'co', 'co2', 'voc', 'nox', 'pm25']

export const FALLBACK_THRESHOLDS: Record<string, Thresholds> = {
  ch4_lel: { fair: 1, elevated: 5, danger: 10 },
  co: { fair: 9, elevated: 35, danger: 70 },
  co2: { fair: 800, elevated: 1000, danger: 5000 },
  voc: { fair: 150, elevated: 250, danger: 400 },
  nox: { fair: 20, elevated: 150, danger: 300 },
  pm25: { fair: 9, elevated: 35, danger: 55.5 },
  pm10: { fair: 55, elevated: 155, danger: 255 },
  rh: { fair: 50, elevated: 60, danger: 101 }, // no Danger level for humidity
}

export const meta = (key: string): MetricMeta => META[key] ?? { ...META.co, name: key, chem: key, unit: '', suffix: '' }

// Colours from the design's tokens that index.css does not define (status/*-text, text/secondary ...)
export const C = {
  clear: '#52b67a',
  fair: '#0166f4',
  elevated: '#fd6c04',
  danger: '#c42621',
  clearText: '#3e9b65',
  elevatedText: '#c0620f',
  secondary: '#66775f',
  faint: '#a3a8a2',
  hairline: '#e3e1d8',
  track: '#e5e6de',
}

export const BAND_COLOR: Record<Band, string> = { clear: C.clear, fair: C.fair, elevated: C.elevated, danger: C.danger }
export const BAND_TEXT: Record<Band, string> = { clear: C.clearText, fair: C.fair, elevated: C.elevatedText, danger: C.danger }
export const BAND_LABEL: Record<Band, string> = { clear: 'Clear', fair: 'Fair', elevated: 'Elevated', danger: 'Danger' }

export function bandOf(v: number, t: Thresholds): Band {
  if (v >= t.danger) return 'danger'
  if (v >= t.elevated) return 'elevated'
  if (v >= t.fair) return 'fair'
  return 'clear'
}

/** The hub's level for a metric as a band (null: no reading) */
export function bandOfLevel(l: Level): Band | null {
  if (l === 'danger') return 'danger'
  if (l === 'attention') return 'elevated'
  if (l === 'fair') return 'fair'
  if (l === 'clear') return 'clear'
  return null
}

/** "1,240", "2.4", "6" */
export function fmt(v: number, key: string, decimals = meta(key).decimals) {
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** Axis and threshold numbers: as few decimals as the step needs */
export function fmtTick(v: number, step: number) {
  const d = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

export function thresholdText(v: number, key: string) {
  const m = meta(key)
  return `${v.toLocaleString('en-US', { minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals })}${m.suffix}`
}

/** Legend ranges: "2,000 and above", "1,000 – 2,000", "below 800" */
export function legendRanges(key: string, t: Thresholds): Record<Band, string> {
  const m = meta(key)
  const n = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals })
  return {
    danger: `${n(t.danger)}${m.suffix} and above`,
    elevated: `${n(t.elevated)} – ${n(t.danger)}${m.suffix}`,
    fair: `${n(t.fair)} – ${n(t.elevated)}${m.suffix}`,
    clear: `below ${n(t.fair)}${m.suffix}`,
  }
}

export type Trend = { text: string; icon: 'arrow-right' | 'arrow-up-right' | 'arrow-down-right' }

/** Steady / Rising slowly / Rising / Rising fast from the last ten minutes of the series,
 *  measured against the width of the metric's normal range (floor to Elevated). */
export function trendOf(points: [number, number | null][], key: string, t: Thresholds, liveValue: number | null, liveAt: number): Trend | null {
  const pts = points.filter((p): p is [number, number] => p[1] != null)
  if (liveValue != null && pts.length) pts.push([Math.max(pts[pts.length - 1][0] + 1, liveAt), liveValue])
  if (pts.length < 2) return null
  const end = pts[pts.length - 1][0]
  const step = pts.length > 1 ? pts[pts.length - 1][0] - pts[pts.length - 2][0] : 60
  const win = Math.max(600, step * 3)
  const recent = pts.filter((p) => p[0] >= end - win)
  if (recent.length < 2) return null
  const n = recent.length
  const mx = recent.reduce((s, p) => s + p[0], 0) / n
  const my = recent.reduce((s, p) => s + p[1], 0) / n
  let num = 0
  let den = 0
  for (const [x, y] of recent) {
    num += (x - mx) * (y - my)
    den += (x - mx) ** 2
  }
  const perHour = den ? (num / den) * 3600 : 0
  const floor = key === 'ch4_lel' ? 1 : meta(key).floor
  const r = perHour / Math.max(1e-6, t.elevated - floor)
  const a = Math.abs(r)
  if (a < 0.03) return { text: 'Steady', icon: 'arrow-right' }
  const dir = r > 0 ? 'Rising' : 'Falling'
  const icon = r > 0 ? 'arrow-up-right' : 'arrow-down-right'
  if (a < 0.3) return { text: `${dir} slowly`, icon }
  if (a < 1.5) return { text: dir, icon }
  return { text: `${dir} fast`, icon }
}

/** Y axis from the metric's floor to a round number above the data and the Elevated line.
 *  Ticks are multiples of the step, the step divides the floor, at most 5 intervals. */
export function yAxis(key: string, t: Thresholds, values: number[]) {
  let lo = meta(key).floor
  const dmax = values.length ? Math.max(...values) : lo
  const dmin = values.length ? Math.min(...values) : lo
  const target = Math.max(dmax * 1.15, t.elevated + (t.elevated - lo) * 0.25)
  const steps: number[] = []
  for (let e = -2; e <= 5; e++) for (const m of [1, 2, 2.5, 4, 5]) steps.push(m * 10 ** e)
  const ok = (s: number) => Math.abs(lo / s - Math.round(lo / s)) < 1e-6
  const fits = (max: number) => steps.find((s) => ok(s) && Math.ceil((target - lo) / s - 1e-9) <= max)
  const step = fits(5) ?? fits(8) ?? Math.max(1, target - lo)
  while (dmin < lo) lo -= step
  const hi = lo + Math.max(1, Math.ceil((target - lo) / step - 1e-9)) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 1000; v += step) ticks.push(+v.toFixed(6))
  return { lo, hi, step, ticks }
}

/** The Fine particles tile also speaks for PM10 when PM10 is the worse of the two */
export function particleKey(room: HubRoom, key: string): string {
  if (key !== 'pm25') return key
  const rank = (k: string) => {
    const b = bandOfLevel(room.metrics.find((x) => x.key === k)?.level ?? 'unknown')
    return b ? ['clear', 'fair', 'elevated', 'danger'].indexOf(b) : -1
  }
  return rank('pm10') > rank('pm25') ? 'pm10' : 'pm25'
}

/** Humidity next to the temperature: "Humid" / "Dry" in its level colour, null when ideal */
export function humidityNote(room: HubRoom): { text: string; color: string } | null {
  const m = room.metrics.find((x) => x.key === 'rh')
  const b = m ? bandOfLevel(m.level) : null
  if (!m || m.value == null || !b || b === 'clear') return null
  const text = b === 'elevated' || b === 'danger' ? 'Too humid' : m.value < 30 ? 'Dry' : 'A bit humid'
  return { text, color: BAND_TEXT[b] }
}

export function tileStatus(room: HubRoom, tileKey: string): { text: string; color: string; band: Band | null } {
  const key = particleKey(room, tileKey)
  const m = room.metrics.find((x) => x.key === key)
  const band = room.level === 'unknown' || !m ? null : bandOfLevel(m.level)
  if (!band) return { text: room.level === 'unknown' ? 'Offline' : m?.status || 'No reading', color: meta(key).tile, band: null }
  return { text: BAND_LABEL[band] + (key !== tileKey ? ' · PM10' : ''), color: band === 'clear' ? meta(key).tile : BAND_TEXT[band], band }
}
