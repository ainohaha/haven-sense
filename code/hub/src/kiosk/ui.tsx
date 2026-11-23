import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

// Shared pieces of the hub screens (Figma components: Sidebar, Button, Dropdown, Toggle ...).

export const HAVEN = '/haven'

export type Nav = 'home' | 'history' | 'birds' | 'settings'

// ---------------------------------------------------------------- time

export function useNow(stepMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), stepMs)
    return () => window.clearInterval(t)
  }, [stepMs])
  return now
}

const tzShort = () => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? ''
  } catch {
    return ''
  }
}

/** "03:38" and "PM EST" (sidebar clock) */
export function sidebarClock(ms: number) {
  const d = new Date(ms)
  const h = d.getHours() % 12 || 12
  return { time: `${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, zone: `${d.getHours() < 12 ? 'AM' : 'PM'} ${tzShort()}`.trim() }
}

/** "3:38 PM" */
export const timeOf = (s: number) => new Date(s * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
/** "3:38" (no AM/PM) */
export const shortTime = (ms: number) => {
  const d = new Date(ms)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`
}
/** "TUE, NOV 8, 2026" */
export const ringDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase()
/** "Tuesday, November 8" */
export const longDate = (ms: number) => new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
/** "Oct 12" */
export const monthDay = (s: number) => new Date(s * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
/** "Mar 3, 2026" */
export const fullDay = (s: number) => new Date(s * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
/** "Yesterday, 10:00 AM" / "Today, 3:02 PM" / "Mon 11:03 PM" */
export function relDayTime(s: number) {
  const d = new Date(s * 1000)
  const today = new Date()
  const y = new Date(today)
  y.setDate(today.getDate() - 1)
  const t = timeOf(s)
  if (d.toDateString() === today.toDateString()) return `Today, ${t}`
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${t}`
  if (today.getTime() - d.getTime() < 6 * 86400e3) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${t}`
  return `${monthDay(s)}, ${t}`
}

export const pretty = (s: string) => s.replace(/'/g, '’')
export const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

// ---------------------------------------------------------------- icons

/** A design icon recoloured with currentColor. name = file in /haven/icons without .svg */
export function Icon({ name, size = 18, w, h, className = '', style }: { name: string; size?: number; w?: number; h?: number; className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden
      className={`icon ${className}`}
      style={{ width: w ?? size, height: h ?? size, ['--icon' as string]: `url(${HAVEN}/icons/${name}.svg)`, ...style }}
    />
  )
}

export const ROOM_ICON_FILE: Record<string, string> = {
  home: 'room-home', bed: 'room-bed', bear: 'room-bear', kitchen: 'room-kitchen', utility: 'room-utility', bath: 'room-bath',
  desk: 'room-desk', car: 'room-car', door: 'room-door', stairs: 'room-stairs', plant: 'room-plant', sofa: 'room-sofa',
}

export function RoomIcon({ icon, size = 42, className = '' }: { icon: string; size?: number; className?: string }) {
  return <Icon name={ROOM_ICON_FILE[icon] ?? 'room-home'} w={size} h={size * 0.983} className={className} />
}

/** Signal bars (4) for a bird's Wi-Fi */
export function Bars({ bars, color }: { bars: number | null; color?: string }) {
  const n = bars ?? 0
  const c = color ?? (n <= 1 ? 'var(--color-elevated)' : 'var(--color-ink)')
  return (
    <span className="inline-flex items-end gap-[2px]" aria-label={`${n} of 4 bars`}>
      {[5, 8, 11, 14].map((hgt, i) => (
        <span key={i} className="w-[3px] rounded-[1px]" style={{ height: hgt, background: i < n ? c : '#dcdcd6' }} />
      ))}
    </span>
  )
}

// ---------------------------------------------------------------- sidebar

const NAV: { key: Nav; label: string; icon: string; w: number; h: number }[] = [
  { key: 'home', label: 'Home', icon: 'nav-home', w: 18.09, h: 18.87 },
  { key: 'history', label: 'History', icon: 'nav-history', w: 18.11, h: 19.65 },
  { key: 'birds', label: 'Birds', icon: 'nav-birds', w: 19.65, h: 16.26 },
  { key: 'settings', label: 'Settings', icon: 'nav-settings', w: 22.9, h: 22.84 },
]

export function Sidebar({ active, onNav }: { active: Nav; onNav: (n: Nav) => void }) {
  const now = useNow(5000)
  const c = sidebarClock(now)
  return (
    <aside className="relative z-[2] flex h-full w-[97px] shrink-0 flex-col items-center justify-between bg-sidebar pt-[33px] pb-[36px]">
      <div className="flex flex-col items-center gap-[35px]">
        <img src={`${HAVEN}/logo.svg`} alt="Haven" className="h-[41.03px] w-[65.63px]" />
        <nav className="flex flex-col gap-5">
          {NAV.map((n) => {
            const on = n.key === active
            return (
              <button
                key={n.key}
                onClick={() => onNav(n.key)}
                aria-current={on ? 'page' : undefined}
                className={`flex h-[55px] w-[75px] flex-col items-center gap-[6px] rounded-sm pt-2 text-[11.5px] leading-[14px] text-ink ${on ? 'bg-card font-semibold shadow-nav' : 'font-normal opacity-40'}`}
              >
                <Icon name={n.icon} w={n.w} h={n.h} />
                {n.label}
              </button>
            )
          })}
        </nav>
      </div>
      <div className="flex flex-col items-center gap-[3px] whitespace-nowrap">
        <p className="text-[16.5px] leading-5 font-semibold text-ink">{c.time}</p>
        <p className="text-[12.5px] leading-4 tracking-[0.125px] text-muted">{c.zone}</p>
      </div>
    </aside>
  )
}

// ---------------------------------------------------------------- buttons and inputs

type BtnProps = {
  children: ReactNode
  onClick?: () => void
  variant?: 'filled' | 'ghost'
  tone?: 'neutral' | 'muted' | 'danger'
  disabled?: boolean
  className?: string
  icon?: string
}

/** The only button in Haven: Filled = white card with Soft lift, Ghost = text. 40 px tall. */
export function Button({ children, onClick, variant = 'filled', tone = 'neutral', disabled, className = '', icon }: BtnProps) {
  const color = tone === 'danger' ? 'text-danger' : tone === 'muted' ? 'text-muted' : 'text-ink'
  const look = variant === 'filled' ? 'bg-card shadow-lift' : 'bg-transparent'
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-10 items-center justify-center gap-[7px] rounded-sm px-4 text-[13.5px] leading-[18px] font-semibold whitespace-nowrap disabled:opacity-40 ${look} ${color} ${className}`}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  )
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-[28px] w-[46px] shrink-0 rounded-full transition-colors ${on ? 'bg-ink' : 'bg-[#e4e4de]'}`}
    >
      <span
        className={`absolute top-[3px] size-[22px] rounded-full bg-white shadow-[0_1px_3px_#26302a33] transition-[left] ${on ? 'left-[21px]' : 'left-[3px]'}`}
      />
    </button>
  )
}

export function Slider({ value, onChange, min = 0, max = 100, className = '', label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; className?: string; label?: string }) {
  const pct = ((value - min) / (max - min)) * 100
  return (
    <input
      type="range"
      aria-label={label}
      className={`slider ${className}`}
      min={min}
      max={max}
      value={value}
      style={{ ['--fill' as string]: `${pct}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  )
}

/** Time ranges always use a Dropdown (design rule) */
export function Dropdown<T extends string | number>({
  value, options, onChange, className = '', align = 'right', width,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  className?: string
  align?: 'left' | 'right'
  width?: number
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const cur = options.find((o) => o.value === value)
  return (
    <div ref={ref} className={`relative ${className}`}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{ width }}
        className="flex h-10 items-center justify-between gap-2 rounded-sm bg-card pr-3 pl-[14px] text-[13.5px] leading-[18px] font-semibold text-ink shadow-lift"
      >
        {cur?.label}
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={15} />
      </button>
      {open && (
        <div
          role="listbox"
          className={`absolute top-[46px] z-30 flex min-w-full flex-col gap-[2px] rounded-[12px] bg-card p-[6px] shadow-dialog ${align === 'right' ? 'right-0' : 'left-0'}`}
          style={{ width: width ? width + 4 : undefined }}
        >
          {options.map((o) => {
            const on = o.value === value
            return (
              <button
                key={String(o.value)}
                role="option"
                aria-selected={on}
                onClick={() => {
                  onChange(o.value)
                  setOpen(false)
                }}
                className={`flex h-10 items-center justify-between gap-6 rounded-[8px] px-[10px] text-left text-[13px] leading-[18px] whitespace-nowrap text-ink ${on ? 'bg-[#f1f2ee] font-semibold' : ''}`}
              >
                {o.label}
                {on && <Icon name="check" size={14} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- layout

/** "< Kitchen" back link above a page title */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="-ml-[6px] flex h-10 items-center gap-[2px] pr-3 pl-[2px] text-[15px] leading-5 text-muted">
      <Icon name="chevron-left" size={16} />
      {label}
    </button>
  )
}

export function PageTitle({ title, subtitle, className = '' }: { title: ReactNode; subtitle?: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <h1 className="font-title text-[24px] leading-[28px] font-medium tracking-[0.24px] text-heading">{title}</h1>
      {subtitle != null && <p className="text-[13.5px] leading-4 text-muted">{subtitle}</p>}
    </div>
  )
}

/** Small uppercase section label, e.g. "AIR QUALITY" */
export function Caps({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`text-[10.5px] leading-[14px] font-medium tracking-[1px] text-muted uppercase ${className}`}>{children}</p>
}

/** Full-screen dialog over everything (scrim covers the sidebar too) */
export function Dialog({ children, onClose, width = 480, className = '' }: { children: ReactNode; onClose?: () => void; width?: number; className?: string }) {
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-scrim/35" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div role="dialog" aria-modal className={`rounded-[18px] bg-card shadow-dialog ${className}`} style={{ width }}>
        {children}
      </div>
    </div>
  )
}

export function Dot({ color, size = 8, className = '' }: { color: string; size?: number; className?: string }) {
  return <span className={`inline-block shrink-0 rounded-full ${className}`} style={{ width: size, height: size, background: color }} />
}
