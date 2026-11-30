import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import type { HubRoom, Safety } from '../hub'
import { Icon, RoomIcon } from '../kiosk/ui'

// Shared pieces of the phone app (Figma page "Mobile - iPhone 16", 393 x 852): status bar
// (only drawn in ?demo, a real phone has its own), Tab bar, Dial, Room row, Large button.

export type Tab = 'home' | 'history' | 'birds' | 'settings'

export const DEMO_FRAME = new URLSearchParams(window.location.search).has('demo')

/** The iOS status bar from the design: drawn only in ?demo so screenshots line up with Figma */
export function StatusBar({ dark = false }: { dark?: boolean }) {
  const c = dark ? '#ffffff' : 'var(--color-ink)'
  if (!DEMO_FRAME) return <div className="shrink-0" style={{ height: 'max(env(safe-area-inset-top), 12px)' }} />
  return (
    <div className="flex h-[54px] w-full shrink-0 items-center justify-between pt-[6px] pr-8 pl-10" style={{ color: c }}>
      <p className="text-[17px] leading-[18px] font-semibold">9:41</p>
      <div className="flex items-center gap-[6px]">
        <div className="flex items-end gap-[1.5px]">
          {[4, 6, 8.5, 11].map((h) => (
            <span key={h} className="w-[3px] rounded-[1px]" style={{ height: h, background: c }} />
          ))}
        </div>
        <Icon name="phone-wifi" size={17} />
        <span className="relative h-[13px] w-[27px] rounded-[4px] border" style={{ borderColor: c }}>
          <span className="absolute top-px left-px h-[9px] w-[19px] rounded-[2px]" style={{ background: c }} />
        </span>
      </div>
    </div>
  )
}

/** Bottom bar of a full-screen flow (no tabs): the home indicator in ?demo, safe area otherwise */
export function HomeIndicator({ dark = false }: { dark?: boolean }) {
  if (!DEMO_FRAME) return <div className="shrink-0" style={{ height: 'max(env(safe-area-inset-bottom), 12px)' }} />
  return (
    <div className="flex h-[34px] shrink-0 items-end justify-center pb-2">
      <span className="h-[5px] w-[134px] rounded-full" style={{ background: dark ? '#fff' : 'var(--color-ink)' }} />
    </div>
  )
}

const TABS: { key: Tab; label: string; icon: string; w: number; h: number }[] = [
  { key: 'home', label: 'Home', icon: 'nav-home', w: 18.09, h: 18.87 },
  { key: 'history', label: 'History', icon: 'nav-history', w: 18.11, h: 19.65 },
  { key: 'birds', label: 'Birds', icon: 'nav-birds', w: 19.65, h: 16.26 },
  { key: 'settings', label: 'Settings', icon: 'nav-settings', w: 22.9, h: 22.84 },
]

export function TabBar({ active, onNav }: { active: Tab; onNav: (t: Tab) => void }) {
  return (
    <nav
      className="flex w-full shrink-0 items-start justify-between border-t border-[#e3e1d8] bg-bg px-7 pt-5"
      style={{ height: DEMO_FRAME ? 84 : undefined, paddingBottom: DEMO_FRAME ? undefined : 'max(env(safe-area-inset-bottom), 14px)' }}
    >
      {TABS.map((t) => {
        const on = t.key === active
        return (
          <button
            key={t.key}
            onClick={() => onNav(t.key)}
            aria-current={on ? 'page' : undefined}
            className={`-mt-3 flex min-h-11 w-16 flex-col items-center justify-start gap-1 pt-3 text-[11.5px] leading-[14px] text-ink ${on ? 'font-semibold' : 'opacity-40'}`}
          >
            <Icon name={t.icon} w={t.w} h={t.h} />
            {t.label}
          </button>
        )
      })}
    </nav>
  )
}

/** A tab screen: status bar, scrolling content, tab bar */
export function TabPage({ tab, onNav, children, className = '' }: { tab: Tab; onNav: (t: Tab) => void; children: ReactNode; className?: string }) {
  return (
    <div className="flex h-full flex-col">
      <StatusBar />
      <main className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain ${className}`}>{children}</main>
      <TabBar active={tab} onNav={onNav} />
    </div>
  )
}

/** The app's width on this phone (the shell is at most 480 px wide), kept up to date on rotation */
export function useScreenWidth() {
  const get = () => Math.min(window.innerWidth, 480)
  const [w, setW] = useState(get)
  useEffect(() => {
    const on = () => setW(get())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

// ---------------------------------------------------------------- Dial (Figma "Dial", 295 x 294)

const DIAL_COLOR: Record<Safety, string> = {
  clear: 'var(--color-headline-clear)',
  attention: 'var(--color-elevated)',
  danger: 'var(--color-danger)',
}

export function Dial({ state, date, headline, subtitle, size = 295, style }: { state: Safety; date: string; headline: string; subtitle: string; size?: number; style?: CSSProperties }) {
  const k = size / 295
  return (
    <div className="relative shrink-0" style={{ width: size, height: size * 0.9964, ...style }}>
      <div className="absolute inset-[0.3%_0.54%_0.36%_0.19%]">
        <img alt="" src={`/haven/phone/glow-${state}.svg`} className={`absolute inset-[-35.85%_-35.75%] block size-[171.6%] max-w-none ${state === 'danger' ? 'breathe' : ''}`} />
      </div>
      <img alt="" src="/haven/phone/track.svg" className="absolute inset-[0_0.49%_0.85%_0.42%] size-[99.09%]" />
      <img alt="" src="/haven/phone/track-stroke.svg" className="absolute inset-[0_0.07%_0_0] h-full w-[99.93%]" />
      <img alt="" src={`/haven/phone/ring-${state}.svg`} className="absolute inset-[0_0_0.06%_0.45%] h-[99.94%] w-[99.55%]" />
      <div className="absolute top-[calc(50%+1.57px)] right-[0.49%] left-[0.42%] flex -translate-y-1/2 flex-col items-center text-center" style={{ gap: 11.631 * k }}>
        <p className="w-full leading-[1.3] font-medium text-muted uppercase" style={{ fontSize: 12.688 * k }}>
          {date}
        </p>
        <p className={`w-full leading-[1.1] ${state === 'clear' ? 'font-semibold' : 'font-bold'}`} style={{ fontSize: 40.179 * k, letterSpacing: -1.7271 * k, color: DIAL_COLOR[state] }}>
          {headline}
        </p>
        <p className="w-full leading-[1.3] text-muted" style={{ fontSize: 12.688 * k }}>
          {subtitle}
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Room row (Figma "Room row/Mobile")

export type RowState = 'clear' | 'attention' | 'danger' | 'offline' | 'none'

export function rowState(r: HubRoom): RowState {
  if (r.level === 'danger') return 'danger'
  if (r.level === 'attention') return 'attention'
  if (r.level === 'none') return 'none'
  if (r.level === 'unknown') return 'offline'
  return 'clear'
}

const ROW: Record<RowState, { text: string; color: string; weight: string; shadow: string }> = {
  clear: { text: 'Clear', color: 'var(--color-clear)', weight: 'font-medium', shadow: 'var(--shadow-lift)' },
  attention: { text: 'Needs attention', color: 'var(--color-attention-text)', weight: 'font-bold', shadow: '0 0 12.5px #fd6c0499' },
  danger: { text: 'Danger', color: 'var(--color-danger-text)', weight: 'font-bold', shadow: '0 0 12.5px #9a2723' },
  offline: { text: 'Offline', color: 'var(--color-muted)', weight: 'font-medium', shadow: 'var(--shadow-lift)' },
  none: { text: 'No bird yet', color: 'var(--color-muted)', weight: 'font-medium', shadow: 'var(--shadow-lift)' },
}

/** detail: shown after the status while the room alerts ("Danger · 24% LEL and rising") */
export function RoomRow({ room, onClick, detail }: { room: HubRoom; onClick: () => void; detail?: string | null }) {
  const st = rowState(room)
  const s = ROW[st]
  const dim = st === 'offline' || st === 'none'
  const fair = st === 'clear' && room.level === 'fair'
  return (
    <button onClick={onClick} className="flex h-[68px] w-full shrink-0 items-center gap-3 rounded-lg bg-card px-[14px] text-left" style={{ boxShadow: s.shadow }}>
      <span className={`flex size-9 shrink-0 items-center justify-center ${dim ? 'text-[#a3a8a3]' : 'text-heading'}`}>
        <RoomIcon icon={room.icon} size={31.243} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px] whitespace-nowrap">
        <span className={`truncate text-[17.5px] leading-[22px] font-semibold tracking-[-0.175px] ${dim ? 'text-muted' : 'text-heading'}`}>{room.name}</span>
        <span className={`truncate text-[13px] leading-4 ${s.weight}`} style={{ color: fair ? 'var(--color-fair)' : s.color }}>
          {(fair ? 'Fair' : s.text) + (detail ? ` · ${detail}` : '')}
        </span>
      </span>
      <Icon name="chevron-right" size={18} className="text-muted" />
    </button>
  )
}

// ---------------------------------------------------------------- buttons

type BigProps = { children: ReactNode; onClick?: () => void; href?: string; icon?: string; tone?: 'neutral' | 'danger' | 'attention' | 'ghost' | 'quiet'; className?: string; disabled?: boolean }

/** Large button (mobile, 54 px). danger / attention are the design's filled emergency buttons. */
export function BigButton({ children, onClick, href, icon, tone = 'neutral', className = '', disabled }: BigProps) {
  const look = {
    neutral: 'bg-card text-ink shadow-lift',
    danger: 'bg-danger text-white uppercase font-bold shadow-[0_1px_1px_#26302a0d,0_6px_9px_#26302a0f]',
    attention: 'bg-elevated text-white shadow-[0_1px_1px_#26302a0d,0_6px_9px_#26302a0f]',
    ghost: 'bg-transparent text-ink',
    quiet: 'bg-[#748176] text-white shadow-lift',
  }[tone]
  const cls = `inline-flex h-[54px] items-center justify-center gap-2 rounded-[15px] px-6 text-[16px] leading-5 font-semibold whitespace-nowrap disabled:opacity-40 ${look} ${className}`
  const inner = (
    <>
      {icon && <Icon name={icon} size={20} />}
      {children}
    </>
  )
  if (href)
    return (
      <a href={href} onClick={onClick} className={cls}>
        {inner}
      </a>
    )
  return (
    <button onClick={onClick} disabled={disabled} className={cls}>
      {inner}
    </button>
  )
}

/** Round 40 px icon button (close, share, add) */
export function IconButton({ icon, label, onClick, dark = false, className = '' }: { icon: string; label: string; onClick: () => void; dark?: boolean; className?: string }) {
  return (
    <button
      aria-label={label}
      onClick={onClick}
      className={`flex size-10 shrink-0 items-center justify-center rounded-full ${dark ? 'bg-black/35 text-white' : 'bg-[#f1f0ea] text-ink'} ${className}`}
    >
      <Icon name={icon} size={20} />
    </button>
  )
}

export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="-my-[10px] -ml-1 flex h-10 items-center gap-[2px] pr-3 pl-[1px] text-[15px] leading-5 text-muted">
      <Icon name="chevron-left" size={18} />
      {label}
    </button>
  )
}

export function PageTitle({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <h1 className={`font-title text-[24px] leading-[28px] font-bold tracking-[0.24px] text-heading ${className}`}>{children}</h1>
}

export function Caption({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`text-[11px] leading-[14px] font-medium tracking-[1px] text-muted uppercase ${className}`}>{children}</p>
}
