import { useEffect, useState, type ReactNode } from 'react'
import type { Bird } from '../api'
import { Icon, RoomIcon, timeOf } from '../ui'

// Pieces shared by the Birds screens (overview, bird detail, Add a Bird).

/** Design colours that have no project token yet */
export const C = {
  secondary: '#66775f', // text/secondary
  clearText: '#3e9b65', // status/clear-text
  elevatedText: '#c0620f', // status/elevated-text
  faint: '#a3a8a2', // text/faint
  divider: '#e9e7e0', // line/divider
  hairline: '#e3e1d8', // line/hairline
  track: '#e5e6de', // fill/track
}

/** Dialogs on the Birds screens use the page background and a 22 px radius (17:1391, 24:1773) */
export const SHEET = 'bg-bg! rounded-[22px]!'

export const SENSOR_COLOR: Record<string, string> = {
  ch4_ratio: 'var(--color-gas)', co: 'var(--color-co)', co2: 'var(--color-co2)', voc: 'var(--color-voc)', nox: 'var(--color-nox)', pm25: 'var(--color-pm)',
}

export const ROOM_ICONS = ['home', 'bed', 'bear', 'kitchen', 'utility', 'bath', 'desk', 'car', 'door', 'stairs', 'plant', 'sofa']

export const STATUS: Record<Bird['status'], { text: string; color: string; dot: string }> = {
  online: { text: 'Online', color: C.clearText, dot: 'var(--color-clear)' },
  weak: { text: 'Weak signal', color: C.elevatedText, dot: 'var(--color-elevated)' },
  calibration_due: { text: 'Calibration due', color: C.elevatedText, dot: 'var(--color-elevated)' },
  offline: { text: 'Offline', color: 'var(--color-muted)', dot: '#b9bdb8' },
}

export const signalWord = (bars: number | null) => (bars == null ? 'No signal' : ['No signal', 'Weak', 'Fair', 'Good', 'Strong'][bars] ?? 'Strong')
export const barsOf = (rssi: number | null) => (rssi == null ? null : rssi > -60 ? 4 : rssi > -67 ? 3 : rssi > -75 ? 2 : 1)
/** "−78 dBm" with a real minus sign */
export const dbm = (rssi: number) => `${rssi < 0 ? '−' : ''}${Math.abs(Math.round(rssi))} dBm`
export const codeOf = (b: Pick<Bird, 'code'>) => (b.code ? `Canary ${b.code}` : 'Canary Bird')

/** "Mon 11:03 PM" within the last week, else "Oct 12, 11:03 PM" */
export function dayTime(s: number) {
  const d = new Date(s * 1000)
  if (Date.now() - d.getTime() < 7 * 86400e3) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${timeOf(s)}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${timeOf(s)}`
}

/** "Chemical fumes" / "Chemical fumes and Fine particles" / "Methane, CO and Fine particles" */
export function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Signal bars (Figma "Signal bars" 12:729): 4 x 4 px bars; one bar is orange */
export function SignalBars({ bars }: { bars: number | null }) {
  const n = bars ?? 0
  const on = n <= 1 ? 'var(--color-elevated)' : 'var(--color-ink)'
  return (
    <span className="inline-flex shrink-0 items-end gap-[2px]" aria-label={`${n} of 4 bars`}>
      {[5, 8, 11, 14].map((h, i) => (
        <span key={i} className="w-1 rounded-[1px]" style={{ height: h, background: i < n ? on : C.hairline }} />
      ))}
    </span>
  )
}

/** "< Birds" (15 px, as on the Birds frames), 40 px touch area */
export function BirdsBack({ onClick, label = 'Birds' }: { onClick: () => void; label?: string }) {
  return (
    <button onClick={onClick} className="-my-[10px] -ml-2 flex h-10 items-center gap-1 self-start pr-3 pl-2 text-[15px] leading-5 text-muted">
      <Icon name="chevron-left" size={16} />
      {label}
    </button>
  )
}

export function Caption({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p className={`text-[11px] leading-[14px] font-semibold tracking-[0.88px] whitespace-nowrap uppercase ${className}`} style={{ color: C.faint }}>
      {children}
    </p>
  )
}

// The four original room icons are 42 px frames with their own padding, the newer ones 24 px frames:
// sizes that give the glyphs the picker's proportions
const PICKER_SIZE: Record<string, number> = { bed: 25.5, bear: 26.5, kitchen: 27, utility: 25.5 }

/** Room icon picker (23:1821): 6 x 2 tiles of 58 px */
export function IconPicker({ value, onChange, icons = ROOM_ICONS }: { value: string; onChange: (icon: string) => void; icons?: string[] }) {
  return (
    <div className="grid w-[398px] grid-cols-6 gap-[10px]" role="radiogroup" aria-label="Room icon">
      {icons.map((ic) => {
        const on = ic === value
        return (
          <button
            key={ic}
            role="radio"
            aria-checked={on}
            aria-label={ic}
            onClick={() => onChange(ic)}
            className={`flex size-[58px] items-center justify-center rounded-[14px] text-ink ${on ? 'border-[1.5px] border-ink bg-sidebar' : 'border'}`}
            style={on ? undefined : { borderColor: C.hairline }}
          >
            <RoomIcon icon={ic} size={PICKER_SIZE[ic] ?? 26} />
          </button>
        )
      })}
    </div>
  )
}

/** A short confirmation along the bottom of the content area */
export function useToast(): [ReactNode, (text: string) => void] {
  const [msg, setMsg] = useState<{ text: string; n: number } | null>(null)
  useEffect(() => {
    if (!msg) return
    const t = window.setTimeout(() => setMsg(null), 3200)
    return () => window.clearTimeout(t)
  }, [msg])
  const node = msg && (
    <div key={msg.n} role="status" className="pointer-events-none absolute bottom-7 left-1/2 z-30 flex h-11 -translate-x-1/2 items-center gap-[10px] rounded-[12px] bg-card px-5 text-[14px] leading-[18px] font-medium whitespace-nowrap text-ink shadow-dialog">
      <Icon name="check" size={16} style={{ color: C.clearText }} />
      {msg.text}
    </div>
  )
  return [node, (text) => setMsg({ text, n: Date.now() })]
}
