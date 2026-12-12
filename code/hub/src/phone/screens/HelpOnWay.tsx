import { useEffect, useState } from 'react'
import { Icon, timeOf, useNow } from '../../kiosk/ui'
import { C } from '../../kiosk/screens/sensorMeta'
import { clearHelp, loadHelp, tel, type HelpStep } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BigButton, HomeIndicator, StatusBar } from '../ui'
import { metricKey, sensorName } from './Home'
import { alertHubOnce, DEMO_CONTACTS, DEMO_TIMELINE, flowRoom, methane, recordCall, useContacts, type TimelineRow } from './helpData'

// Help on the way 31:2999. Nothing tells Haven when responders will arrive, so outside ?demo the
// dark card shows how long ago this phone called 911 instead of an ETA. UPDATES lists what this
// phone did (the help log in data.ts) and the room's live reading.

const STEP: Record<HelpStep['kind'], { color: string; title: (n: Names) => string; detail: (n: Names) => string }> = {
  called_911: { color: C.danger, title: () => '911 called', detail: () => 'From this phone' },
  called_gas: { color: C.elevated, title: () => 'Gas emergency line called', detail: (n) => n.gas || 'Gas company' },
  called_electric: { color: C.elevated, title: () => 'Electric emergency line called', detail: (n) => n.electric || 'Electric company' },
  called_contact: { color: C.clear, title: (n) => `${n.contact || 'Emergency contact'} called`, detail: () => 'From this phone' },
  called_technician: { color: C.clear, title: () => 'Haven technician called', detail: () => 'From this phone' },
  hub_alerted: { color: C.fair, title: () => 'Household alerted', detail: () => 'Haven sent an alert to your other phones' },
  shared: { color: C.fair, title: () => 'Live readings shared', detail: () => 'Responders see the readings and leak spot' },
}
type Names = { gas: string; electric: string; contact: string }

export function HelpOnWay({ link, go, demo, route }: PhoneProps & { route: PhoneRoute }) {
  const now = useNow(15000)
  const [, setNonce] = useState(0)
  const help = demo ? { room: null, steps: [] } : loadHelp()
  const r = flowRoom(link, (route.name === 'helpOnWay' ? route.room : null) ?? help.room)
  const roomId = r?.id ?? null
  const [c] = useContacts(demo)
  const address = demo ? DEMO_CONTACTS.address : c.address

  // arriving from Home's "Call emergency services": tell the hub (once) so the other phones get a push
  useEffect(() => {
    if (demo) return
    alertHubOnce(link, roomId).then(() => setNonce((n) => n + 1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const last911 = [...help.steps].reverse().find((s) => s.kind === 'called_911')
  // the reading behind the alert (methane unless another sensor raised it)
  const key = r ? metricKey(r) : null
  const reading = methane(r, key && r?.metrics.some((m) => m.key === key) ? key : 'ch4_lel')
  const names: Names = { gas: c.gasName, electric: c.electricName, contact: c.contactName }
  const rows: TimelineRow[] = demo
    ? DEMO_TIMELINE
    : [
        ...help.steps.map((s) => ({ color: STEP[s.kind].color, title: STEP[s.kind].title(names), detail: `${timeOf(s.at)} · ${STEP[s.kind].detail(names)}` })),
        ...(r
          ? [
              {
                color: reading?.color ?? C.faint,
                title: reading ? `${reading.name} ${reading.text}` : `${r.name}: ${r.label}`,
                detail: `${timeOf(now / 1000)} · live reading`,
                right: reading?.status,
                rightColor: reading?.color,
              },
            ]
          : []),
      ]
  const mins = last911 ? Math.max(0, Math.floor((now / 1000 - last911.at) / 60)) : 0

  return (
    <div className="flex h-full flex-col">
      <StatusBar />
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div className="flex flex-col gap-10 px-5 pt-5 pb-3">
          <div className="flex flex-col gap-[25px]">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-[2px]">
                {r && <p className="text-[12.5px] leading-4 text-muted">{(r.worst ? `${sensorName(r)} · ` : '') + r.name}</p>}
                <h1 className="font-title text-[24px] leading-[28px] font-bold text-ink">{demo || last911 ? 'Help is on the way' : 'Stay safe outside'}</h1>
              </div>
              <div className="flex flex-col gap-[2px] rounded-[20px] bg-ink px-[18px] py-4 text-white">
                <p className="flex items-baseline gap-2">
                  <span className="text-[44px] leading-[50px] font-semibold tracking-[-1.32px]">{demo ? '6 min' : last911 ? `${mins < 1 ? '<1' : mins} min` : '911'}</span>
                  <span className="text-[15px] leading-5 opacity-70">{demo ? 'away' : last911 ? 'since you called 911' : 'not called from this phone'}</span>
                </p>
                <p className="text-[14px] leading-[18px] opacity-80">
                  {demo ? (
                    <>
                      Fire department arriving at <b className="font-bold">{address}</b>
                    </>
                  ) : last911 && address ? (
                    <>
                      Meet responders outside <b className="font-bold">{address}</b>
                    </>
                  ) : last911 ? (
                    `Called at ${timeOf(last911.at)}. Meet responders outside.`
                  ) : (
                    'Call from outside, away from the house'
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <p className="pt-[6px] text-[11px] leading-[14px] font-semibold tracking-[0.88px] text-faint uppercase">Updates</p>
              <ol className="relative flex flex-col">
                {rows.length > 1 && <span className="absolute top-2 bottom-[22px] left-[4.25px] w-[1.5px] bg-[#e3e1d8]" />}
                {rows.map((row, i) => (
                  <li key={i} className="relative flex items-start gap-[14px] pb-[14px]">
                    <span className="mt-[5px] size-[10px] shrink-0 rounded-full" style={{ background: row.color }} />
                    <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
                      <span className="text-[14.5px] leading-[18px] font-medium text-ink">{row.title}</span>
                      <span className="text-[12.5px] leading-4 text-muted">{row.detail}</span>
                    </span>
                    {row.right && (
                      <span className="shrink-0 text-[13px] leading-[18px] font-semibold" style={{ color: row.rightColor ?? 'var(--color-ink)' }}>
                        {row.right}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </div>

          <div className="flex items-start gap-[10px] rounded-[16px] bg-[#fcebdc] px-[14px] py-3">
            <Icon name="phelp-alert" size={18} className="text-[#c0620f]" />
            <p className="min-w-0 flex-1 text-[14px] leading-[18px] font-bold text-ink">Stay outside and away from the house. Don’t go back in until responders arrive.</p>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-[10px] px-5">
        <BigButton
          href={tel('911')}
          className="w-full"
          onClick={() => {
            recordCall(link, roomId, 'called_911', demo)
            setNonce((n) => n + 1)
          }}
        >
          <span className="flex items-center gap-2 text-danger">
            <Icon name="phone-call" size={20} />
            {demo || last911 ? 'Call 911 again' : 'Call 911'}
          </span>
        </BigButton>
        <BigButton
          tone="ghost"
          className="w-full"
          onClick={() => {
            if (!demo) clearHelp()
            go({ name: 'home' })
          }}
        >
          I’m safe outside
        </BigButton>
      </div>
      <HomeIndicator />
    </div>
  )
}
