import type { HubLink } from '../../hub'
import { HAVEN, longDate, shortTime, timeOf, useNow } from '../ui'
import { birdsLine } from './Home'

// Night mode during quiet hours 21:1348 and the screensaver 21:1372. Any tap wakes the screen.

const NIGHT_RING: Record<string, { ring: string; glow: string }> = {
  clear: { ring: '#4c9e6c', glow: '#52b67a' },
  attention: { ring: '#e0731f', glow: '#fd6c04' },
  danger: { ring: '#c42621', glow: '#c42621' },
}

export function Night({ link, off, onWake }: { link: HubLink; off: boolean; onWake: () => void }) {
  const now = useNow(5000)
  if (off) return <button aria-label="Wake the screen" onClick={onWake} className="absolute inset-0 z-50 bg-black" />
  const level = link.overall?.level ?? 'clear'
  const c = NIGHT_RING[level]
  const quietEnd = link.overall?.quiet_s ? timeOf(Date.now() / 1000 + link.overall.quiet_s) : null
  const headline = level === 'danger' ? 'GET OUT' : level === 'attention' ? 'Attention' : 'All clear'
  const dot = (lvl: string) => (lvl === 'danger' ? '#c42621' : lvl === 'attention' ? '#fd6c04' : lvl === 'unknown' ? '#5d635e' : '#4c9e6c')
  return (
    <button aria-label="Wake the screen" onClick={onWake} className="absolute inset-0 z-50 block cursor-default bg-night text-left">
      <div className="absolute top-[150px] left-[96px] size-[300px]">
        <div className="absolute inset-0 rounded-full" style={{ boxShadow: `0 0 34px ${c.glow}55, inset 0 0 34px ${c.glow}26` }} />
        <div className="absolute inset-0 rounded-full border-[13px]" style={{ borderColor: c.ring }} />
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-[6px] pt-1">
          <p className="text-[38px] leading-[46px] font-bold tracking-[-0.95px] text-[#eef0ec]">{headline}</p>
          <p className="text-[17px] leading-[22px] tracking-[0.17px] text-[#8d938e]">{birdsLine(link)}</p>
        </div>
      </div>
      <div className="absolute top-[164px] left-[468px] flex flex-col">
        <p className="text-[96px] leading-[100px] font-normal tracking-[-2.4px] text-[#eef0ec]">{shortTime(now)}</p>
        <p className="text-[14.5px] leading-5 text-[#8d938e]">{quietEnd ? `Quiet hours until ${quietEnd}` : longDate(now)}</p>
        <div className="flex flex-col gap-3 pt-9">
          {link.rooms.map((r) => (
            <div key={r.id} className="flex h-5 items-center gap-3">
              <span className="size-2 rounded-full" style={{ background: dot(r.level) }} />
              <span className="text-[15px] leading-5 text-[#9ba19c]">{r.name}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="absolute top-[556px] w-full text-center text-[12.5px] leading-4 text-[#5d635e]">Tap anywhere to wake</p>
    </button>
  )
}

export function Screensaver({ link, onWake }: { link: HubLink; onWake: () => void }) {
  const now = useNow(5000)
  const level = link.overall?.level ?? 'clear'
  const status = level === 'clear' ? 'All clear' : level === 'attention' ? 'Attention' : 'GET OUT'
  return (
    <button aria-label="Wake the screen" onClick={onWake} className="absolute inset-0 z-50 block cursor-default bg-bg">
      <div className="absolute top-[188px] left-0 flex w-full flex-col items-center">
        <p className="text-[124px] leading-[140px] font-semibold tracking-[-3.1px] text-ink">{shortTime(now)}</p>
        <p className="pt-1 text-[17px] leading-[22px] text-muted">{longDate(now)}</p>
        <p className="pt-[34px] text-[14.5px] leading-5 text-muted">
          {status} · {birdsLine(link)}
        </p>
      </div>
      <img alt="" src={`${HAVEN}/logo.svg`} className="absolute top-[520px] left-[479.2px] h-[41px] w-[65.6px]" />
    </button>
  )
}
