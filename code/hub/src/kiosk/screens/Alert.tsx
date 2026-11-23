import { useState } from 'react'
import type { HubRoom } from '../../hub'
import { alertGas, GAS_TEXT, metricValue } from '../alerts'
import { EmergencyButton, StatusRing } from '../parts'
import { Button, Dialog, HAVEN, ringDate, timeOf, useNow } from '../ui'

// Full-screen alerts: Gas 16:1091 · CO 20:1353 · Alarm silenced 20:1283 · Back to normal 20:1319.
// Tapping the dial asks to confirm, then goes back to Home (which still shows GET OUT and the
// live reading); the alarm itself keeps sounding until the air is clear.

function Steps({ items }: { items: string[] }) {
  return (
    <div className="flex flex-col gap-[14px] pt-[30px]">
      {items.map((t, i) => (
        <div key={i} className="flex items-center gap-[14px]">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-[14px] border-[1.5px] border-white text-[14px] leading-[18px] font-semibold text-white">{i + 1}</span>
          <span className="text-[17px] leading-[22px] font-medium whitespace-nowrap text-white">{t}</span>
        </div>
      ))}
    </div>
  )
}

function Tag({ text, pulse }: { text: string; pulse?: boolean }) {
  return (
    <div className="flex items-center gap-[10px]">
      <span className="relative size-[10px]">
        <img alt="" src={`${HAVEN}/icons/alarm-dot.svg`} className={`absolute inset-[-50%] block size-[20px] max-w-none ${pulse ? 'pulse' : ''}`} />
      </span>
      <p className="text-[12.5px] leading-[14px] font-semibold tracking-[1px] whitespace-nowrap text-white uppercase opacity-85">{text}</p>
    </div>
  )
}

export function DangerAlert({
  room, trend, onDismiss, onEmergency, onLive,
}: {
  room: HubRoom
  trend: 'rising' | 'falling' | 'steady'
  onDismiss: () => void
  onEmergency: () => void
  onLive: () => void
}) {
  const now = useNow(30000)
  const [confirm, setConfirm] = useState(false)
  const gas = alertGas(room)
  const g = GAS_TEXT[gas]
  const v = metricValue(room, gas)
  const silenced = room.hushS > 0
  const tag = silenced
    ? `Alarm silenced · ${timeOf(room.hushAt ?? Date.now() / 1000)}`
    : `Danger · ${room.name} · Alarm sounding`
  const reading = [
    v.value == null ? 'No reading' : silenced ? `${v.text} · still above Danger` : trend === 'steady' ? v.text : `${v.text} and ${trend}`,
    room.code ? `Canary ${room.code}` : null,
  ].filter(Boolean).join(' · ')
  const twoLines = g.detected.length > 18
  return (
    <div className="absolute inset-0 z-30 flex items-center bg-alert-bg px-16">
      <div className="flex w-[426px] shrink-0 flex-col">
        <Tag text={tag} pulse={!silenced} />
        <div className="flex flex-col gap-[6px] pt-[18px] text-white">
          <p className={`text-[48px] leading-[54px] font-bold tracking-[-1.2px] ${twoLines ? 'w-[426px]' : 'whitespace-nowrap'}`}>{g.detected}</p>
          <p className="text-[17px] leading-5 whitespace-nowrap opacity-80">{reading}</p>
        </div>
        <Steps items={silenced ? g.silenced : g.steps} />
        <div className="flex items-center gap-[14px] pt-9">
          <EmergencyButton onClick={onEmergency} />
          <button onClick={onLive} className="h-12 rounded-[14px] bg-white/18 px-6 text-[16px] leading-[18px] font-semibold whitespace-nowrap text-white">
            See live reading
          </button>
        </div>
      </div>
      <button aria-label="Hide the alert screen" onClick={() => setConfirm(true)} className="absolute top-[94px] left-[546px] size-[412px] rounded-full" />
      <StatusRing state="danger" date={ringDate(now)} headline="GET OUT" subtitle={`DANGER IN ${room.name.toUpperCase()}`} className="top-0 left-[441px]" onDark />
      {confirm && (
        <Dialog onClose={() => setConfirm(false)} width={420}>
          <div className="flex flex-col gap-2 px-6 pt-6 pb-2">
            <p className="text-[19px] leading-6 font-semibold text-heading">Go back to the home screen?</p>
            <p className="text-[13.5px] leading-[19px] text-muted">
              The alarm keeps sounding until the air in the {room.name.toLowerCase()} is clear. Home keeps showing the live reading.
            </p>
          </div>
          <div className="flex justify-end gap-2 px-4 pt-3 pb-4">
            <Button variant="ghost" tone="muted" onClick={() => setConfirm(false)}>
              Stay here
            </Button>
            <Button onClick={onDismiss}>Go to home</Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

export function BackToNormal({
  room, gas, since, onDone, onHistory,
}: {
  room: HubRoom
  gas: ReturnType<typeof alertGas>
  since: number // when it went back to clear (unix s)
  onDone: () => void
  onHistory: () => void
}) {
  const now = useNow(15000)
  const g = GAS_TEXT[gas]
  const v = metricValue(room, gas)
  const mins = Math.max(0, Math.floor(now / 1000 - since) / 60)
  const reading = [
    v.value == null ? null : mins >= 1 ? `${v.text} for ${Math.floor(mins)} minute${Math.floor(mins) === 1 ? '' : 's'}` : v.text,
    room.code ? `Canary ${room.code}` : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className="absolute inset-0 z-30 flex items-center bg-clear-bg px-16">
      <div className="flex w-[426px] shrink-0 flex-col">
        <div className="flex items-center gap-[10px]">
          <span className="size-[10px] rounded-full bg-white" />
          <p className="text-[12.5px] leading-[14px] font-semibold tracking-[1px] whitespace-nowrap text-white uppercase opacity-85">
            Clear · {room.name} · {timeOf(since)}
          </p>
        </div>
        <div className="flex flex-col gap-[6px] pt-[18px] text-white">
          <p className={`text-[48px] leading-[54px] font-bold tracking-[-1.2px] ${g.normal.length > 18 ? 'w-[426px]' : 'whitespace-nowrap'}`}>{g.normal}</p>
          <p className="text-[17px] leading-5 whitespace-nowrap opacity-80">{reading}</p>
        </div>
        <Steps items={g.after(room.name)} />
        <div className="flex items-center gap-[14px] pt-9">
          <button onClick={onDone} className="h-12 rounded-[14px] bg-white px-6 text-[16px] leading-[18px] font-semibold text-[#3f9a64] shadow-lift">
            Done
          </button>
          <button onClick={onHistory} className="h-12 rounded-[14px] bg-white/18 px-6 text-[16px] leading-[18px] font-semibold text-white">
            View in History
          </button>
        </div>
      </div>
      <StatusRing state="clear" date={ringDate(now)} headline="All clear" subtitle={`${room.name} cleared`} className="top-0 left-[441px]" onDark />
    </div>
  )
}
