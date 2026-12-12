import type { HubRoom } from '../../hub'
import { useTrends } from '../../kiosk/alerts'
import { ringDate, useNow } from '../../kiosk/ui'
import { birdsLine } from '../../kiosk/screens/Home'
import { logHelp, tel } from '../data'
import type { PhoneProps } from '../routes'
import { BigButton, Dial, RoomRow, rowState, useScreenWidth } from '../ui'

// Home: All clear 29:2500 · Attention 112:4092 (Get help, Find the leak) · Danger 112:4218
// (Call emergency services: dials 911, then shows Help on the way)

export function Home({ link, go }: PhoneProps) {
  const now = useNow(30000)
  const trend = useTrends()
  const level = link.overall?.level ?? 'clear'
  const alertRoom: HubRoom | null =
    link.rooms.find((r) => r.level === 'danger') ?? link.rooms.find((r) => r.level === 'attention') ?? null
  const headline = level === 'danger' ? 'GET OUT' : level === 'attention' ? 'Attention' : 'All clear'
  const what = alertRoom ? `${sensorName(alertRoom)} · ${alertRoom.name}` : null
  const subtitle = !link.connected ? 'Connecting to your home…' : what && level !== 'clear' ? what : birdsLine(link)
  const alerting = level !== 'clear'
  const width = useScreenWidth()
  const dial = Math.min(alerting ? 295 : 298.07, width - 32)

  const detail = (r: HubRoom) => {
    const st = rowState(r)
    if (st !== 'danger' && st !== 'attention') return null
    if (st !== 'danger') return null
    const key = metricKey(r)
    const m = r.metrics.find((x) => x.key === key)
    if (!m || m.value == null) return r.worst === 'plume' ? 'gas seen on camera' : null
    const reading = `${m.display}${m.unit ? ` ${m.unit}` : ''}`
    const t = trend(`${r.id}:${key}`, m.value)
    return t === 'steady' ? reading : `${reading} and ${t}`
  }

  return (
    <div className={`flex flex-col items-center px-5 pb-4 ${alerting ? 'gap-[35px] pt-[60px]' : 'gap-[37px] pt-[53px]'}`}>
      <Dial state={level} date={ringDate(now)} headline={headline} subtitle={subtitle} size={dial} />
      {level === 'danger' && (
        <BigButton
          tone="danger"
          icon="phone-call"
          href={tel('911')}
          className="w-[307px] max-w-full"
          onClick={() => {
            logHelp(alertRoom?.id ?? null, 'called_911')
            window.setTimeout(() => go({ name: 'helpOnWay', room: alertRoom?.id ?? null }), 400)
          }}
        >
          Call emergency services
        </BigButton>
      )}
      {level === 'attention' && (
        <div className="flex w-full gap-[10px]">
          <BigButton tone="attention" icon="phone-call" className="flex-1" onClick={() => go({ name: 'help', room: alertRoom?.id ?? null })}>
            Get help
          </BigButton>
          <BigButton tone="ghost" icon="phone-locate" className="flex-1" onClick={() => alertRoom && go({ name: 'leak', room: alertRoom.id, step: 1 })}>
            Find the leak
          </BigButton>
        </div>
      )}
      <div className={`flex w-full flex-col ${alerting ? 'gap-[15px]' : 'gap-3'}`}>
        {link.rooms.map((r) => (
          <RoomRow key={r.id} room={r} detail={detail(r)} onClick={() => go({ name: 'room', room: r.id })} />
        ))}
        {link.connected && !link.rooms.length && <p className="py-6 text-center text-[15px] text-muted">No rooms yet. Add a bird on the hub.</p>}
      </div>
    </div>
  )
}

/** The sensor behind a room's alert (a camera plume names the sensor that confirmed it) */
export function metricKey(r: HubRoom): string | null {
  const k = r.worst === 'plume' ? r.confirmedBy : r.worst
  return k === 'co_exposure' ? 'co' : k
}

const NAMES: Record<string, string> = { ch4_lel: 'Methane', co: 'Carbon monoxide', co2: 'Stuffiness', voc: 'Chemical fumes', nox: 'Combustion fumes', pm25: 'Fine particles', pm10: 'Coarse particles', rh: 'Humidity' }

export function sensorName(r: HubRoom) {
  if (r.worst === 'plume' && !r.confirmedBy) return 'Possible gas'
  return NAMES[metricKey(r) ?? ''] ?? 'Air quality'
}
