import type { ReactNode } from 'react'
import type { HubRoom, Safety } from '../hub'
import { HAVEN, Icon, RoomIcon } from './ui'

// Figma components "Status ring" (9:524) and "Room card" (9:482)

const HEADLINE_COLOR: Record<Safety, string> = {
  clear: 'var(--color-headline-clear)',
  attention: 'var(--color-elevated)',
  danger: 'var(--color-danger)',
}

/** 620 x 600 box; the ring itself is ~412 px, centred. */
export function StatusRing({
  state, date, headline, subtitle, className = '', style, below, onDark,
}: {
  state: Safety
  date: string
  headline: string
  subtitle?: ReactNode
  className?: string
  style?: React.CSSProperties
  below?: ReactNode // replaces the subtitle (Danger: the emergency button)
  onDark?: boolean // full-screen alert: the ring art is a 412 px circle that covers the rim
}) {
  const dir = `${HAVEN}/ring/${state}`
  return (
    <div className={`pointer-events-none absolute h-[600px] w-[620px] ${className}`} style={style}>
      <div className="absolute top-[95.44px] left-[105.44px] size-[409.12px]">
        <img alt="" src={`${dir}/glow.svg`} className={`absolute inset-[-24.2%] block size-[148.4%] max-w-none ${state === 'danger' ? 'breathe' : ''}`} />
      </div>
      <img alt="" src={`${HAVEN}/ring/face.svg`} className="absolute top-[94.2px] left-[106.4px] size-[408.36px]" />
      <img alt="" src={`${HAVEN}/ring/rim.svg`} className="absolute top-[94.2px] left-[104.65px] size-[411.86px]" />
      {onDark ? (
        <img alt="" src={`${dir}/ring.svg`} className="absolute top-[94px] left-[105px] size-[412px]" />
      ) : (
        <img alt="" src={`${dir}/ring.svg`} className="absolute top-[94.2px] left-[106.52px] h-[411.6px] w-[410.27px]" />
      )}
      <div className="absolute top-[calc(50%+0.7px)] left-[calc(50%+0.58px)] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-[7px]">
        <p className="text-[15.2px] leading-5 font-medium tracking-[0.456px] whitespace-nowrap text-muted">{date}</p>
        <p className="text-[55px] leading-[64px] font-bold tracking-[-1.375px] whitespace-nowrap" style={{ color: HEADLINE_COLOR[state] }}>
          {headline}
        </p>
        {below ? (
          <div className="pointer-events-auto">{below}</div>
        ) : (
          subtitle != null && (
            <div className="pt-[9px]">
              <p className="text-[18px] leading-[22px] tracking-[0.18px] whitespace-nowrap text-muted">{subtitle}</p>
            </div>
          )
        )}
      </div>
    </div>
  )
}

/** Red "ALERT EMERGENCY SERVICES" (the one filled colour button the design allows) */
export function EmergencyButton({ onClick, size = 'large' }: { onClick: () => void; size?: 'large' | 'small' }) {
  const big = size === 'large'
  return (
    <button
      onClick={onClick}
      className={`flex items-center justify-center whitespace-nowrap bg-alert-button text-white uppercase shadow-[0_1px_1px_#26302a0d,0_5px_8px_#26302a0f] ${
        big ? 'h-12 gap-[7px] rounded-[13.3px] px-[21.3px] text-[14.2px] leading-[17.8px] font-bold' : 'h-[41.5px] gap-[6px] rounded-[11.5px] px-[18px] text-[12.3px] leading-[15px] font-bold'
      }`}
    >
      {big && <Icon name="phone" size={17.8} />}
      Alert emergency services
    </button>
  )
}

export type CardState = 'clear' | 'attention' | 'danger' | 'offline' | 'none'

export function cardState(r: HubRoom): CardState {
  if (r.level === 'danger') return 'danger'
  if (r.level === 'attention') return 'attention'
  if (r.level === 'none') return 'none'
  if (r.level === 'unknown') return 'offline'
  return 'clear'
}

const CARD_STATUS: Record<CardState, { text: string; color: string; weight: string; glow: string }> = {
  clear: { text: 'Clear', color: 'var(--color-clear)', weight: 'font-medium', glow: '' },
  attention: { text: 'Needs attention', color: 'var(--color-attention-text)', weight: 'font-semibold', glow: '0 0 0 1px #fd6c0426, 0 0 18px #fd6c0466' },
  danger: { text: 'Danger', color: 'var(--color-danger-text)', weight: 'font-semibold', glow: '0 0 0 1px #9a272326, 0 0 25px #9a272380' },
  offline: { text: 'Offline · tap to reconnect', color: 'var(--color-muted)', weight: 'font-normal', glow: '' },
  none: { text: 'No bird yet', color: 'var(--color-muted)', weight: 'font-normal', glow: '' },
}

/** detail: the live reading, shown after the status while a room alerts ("Danger · 120 ppm CO") */
export function RoomCard({ room, onClick, detail }: { room: HubRoom; onClick: () => void; detail?: string | null }) {
  const st = cardState(room)
  const s = CARD_STATUS[st]
  const dim = st === 'offline' || st === 'none'
  const status = (st === 'clear' && room.level === 'fair' ? 'Fair' : s.text) + (detail ? ` · ${detail}` : '')
  return (
    <button
      onClick={onClick}
      className="flex h-[78px] w-[295px] shrink-0 items-center gap-3 rounded-lg bg-card pl-[18px] text-left"
      style={{ boxShadow: s.glow || 'var(--shadow-lift)' }}
    >
      <span className={`flex size-[47px] items-center justify-center ${dim ? 'text-[#a3a8a3]' : 'text-heading'}`}>
        <RoomIcon icon={room.icon} size={42.22} />
      </span>
      <span className="flex flex-col gap-[3px] pb-[2px] whitespace-nowrap">
        <span className={`text-[22.5px] leading-[28px] font-semibold tracking-[-0.225px] ${dim ? 'text-[#7d837d]' : 'text-heading'}`}>{room.name}</span>
        <span className={`text-[13.5px] leading-4 ${s.weight}`} style={{ color: room.level === 'fair' ? 'var(--color-fair)' : s.color }}>
          {status}
        </span>
      </span>
    </button>
  )
}
