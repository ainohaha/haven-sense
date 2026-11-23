import { useRef } from 'react'
import type { HubRoom } from '../hub'

// What the alert screens say for each gas, and the reading line ("120 ppm and rising").

export type AlertGas = 'ch4_ratio' | 'co' | 'gas'

export function alertGas(r: HubRoom): AlertGas {
  const k = r.worst === 'plume' ? r.confirmedBy : r.worst
  if (k === 'co' || k === 'co_exposure') return 'co'
  if (k === 'ch4_ratio') return 'ch4_ratio'
  return 'gas'
}

export const GAS_TEXT: Record<AlertGas, { name: string; detected: string; normal: string; steps: string[]; silenced: string[]; after: (room: string) => string[] }> = {
  ch4_ratio: {
    name: 'Methane',
    detected: 'Methane detected',
    normal: 'Methane normal',
    steps: ['Leave the house now', 'Don’t use switches, flames or phones indoors', 'Call 911 or your gas utility from outside'],
    silenced: ['Leave the house now with everyone inside', 'Don’t use switches, flames or phones indoors', 'Call 911 or your gas utility from outside'],
    after: (room) => ['It’s safe to go back inside', `Open windows to air out the ${room.toLowerCase()}`, 'Have the stove checked before using it again'],
  },
  co: {
    name: 'Carbon monoxide',
    detected: 'Carbon monoxide detected',
    normal: 'Carbon monoxide normal',
    steps: ['Get everyone outside to fresh air now', 'Headache, dizziness or nausea? Call 911', 'Don’t go back in until the hub says it’s clear'],
    silenced: ['Get everyone outside to fresh air now', 'Headache, dizziness or nausea? Call 911', 'Don’t go back in until the hub says it’s clear'],
    after: (room) => ['It’s safe to go back inside', `Open windows to air out the ${room.toLowerCase()}`, 'Have heaters and gas appliances checked before using them'],
  },
  gas: {
    name: 'Gas',
    detected: 'Gas leak detected',
    normal: 'Air back to normal',
    steps: ['Leave the house now', 'Don’t use switches, flames or phones indoors', 'Call 911 or your gas utility from outside'],
    silenced: ['Leave the house now with everyone inside', 'Don’t use switches, flames or phones indoors', 'Call 911 or your gas utility from outside'],
    after: (room) => ['It’s safe to go back inside', `Open windows to air out the ${room.toLowerCase()}`, 'Have gas appliances checked before using them again'],
  },
}

export function metricValue(r: HubRoom, gas: AlertGas): { value: number | null; text: string } {
  const key = gas === 'gas' ? r.metrics.find((m) => m.key === 'ch4_ratio')?.value != null ? 'ch4_ratio' : 'co' : gas
  const m = r.metrics.find((x) => x.key === key)
  if (!m || m.value == null) return { value: null, text: 'No reading' }
  if (key === 'ch4_ratio') return { value: m.value, text: `${m.value.toFixed(1)}× baseline` }
  return { value: m.value, text: `${Math.round(m.value)} ppm` }
}

/** Short reading for a room card: "120 ppm CO" */
export function cardReading(r: HubRoom): string | null {
  const key = r.worst === 'plume' ? r.confirmedBy ?? 'plume' : r.worst
  if (key === 'plume') return 'gas seen on camera'
  const m = r.metrics.find((x) => x.key === (key === 'co_exposure' ? 'co' : key))
  if (!m || m.value == null) return null
  if (m.key === 'ch4_ratio') return `${m.value.toFixed(1)}× methane`
  const chem: Record<string, string> = { co: 'CO', co2: 'CO₂', voc: 'VOC', nox: 'NOₓ', pm25: 'PM2.5' }
  return `${m.display}${m.unit && m.unit !== '' ? ` ${m.unit}` : ''} ${chem[m.key] ?? ''}`.trim()
}

/** Rising / falling / steady from the last ~30 s of readings, per room+metric */
export function useTrends() {
  const hist = useRef(new Map<string, { t: number; v: number }[]>())
  return (key: string, v: number | null): 'rising' | 'falling' | 'steady' => {
    if (v == null) return 'steady'
    const now = Date.now()
    const h = hist.current.get(key) ?? []
    if (!h.length || now - h[h.length - 1].t > 900) h.push({ t: now, v })
    while (h.length && now - h[0].t > 30000) h.shift()
    hist.current.set(key, h)
    const first = h[0].v
    const d = v - first
    const tol = Math.max(Math.abs(first) * 0.05, key.endsWith('ch4_ratio') ? 0.05 : 1)
    return d > tol ? 'rising' : d < -tol ? 'falling' : 'steady'
  }
}
