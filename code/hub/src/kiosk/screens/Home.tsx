import type { HubLink, HubRoom } from '../../hub'
import { cardReading } from '../alerts'
import { cardState, EmergencyButton, RoomCard, StatusRing } from '../parts'
import { Icon, ringDate, useNow } from '../ui'

// Home: All clear 9:525 · Needs attention 9:598 · Danger 9:671 · Two rooms 20:1387 ·
// Bird offline 16:1132 · Hub Wi-Fi lost 21:1383

export function birdsLine(link: Pick<HubLink, 'overall' | 'rooms'>) {
  const total = link.overall?.total_birds ?? link.rooms.filter((r) => r.level !== 'none').length
  const active = link.overall?.active_birds ?? link.rooms.filter((r) => r.level !== 'none' && r.level !== 'unknown').length
  const word = total === 1 ? 'canary' : 'canaries'
  if (!total) return 'No canaries yet'
  return active === total ? `${total} ${word} active` : `${active} of ${total} ${word} active`
}

export function Home({
  link, wifiLost, onRoom, onEmergency, onWifi,
}: {
  link: HubLink
  wifiLost: boolean
  onRoom: (r: HubRoom) => void
  onEmergency: (room: string | null) => void
  onWifi: () => void
}) {
  const now = useNow(30000)
  const level = link.overall?.level ?? 'clear'
  const danger = link.rooms.find((r) => r.level === 'danger') ?? null
  const headline = level === 'danger' ? 'GET OUT' : level === 'attention' ? 'Attention' : 'All clear'
  const rooms = link.rooms.slice(0, 5)
  return (
    <div className="relative h-full min-w-0 flex-1">
      <StatusRing
        state={level}
        date={ringDate(now)}
        headline={headline}
        subtitle={link.connected ? birdsLine(link) : 'Connecting to the hub…'}
        below={level === 'danger' ? <EmergencyButton size="small" onClick={() => onEmergency(danger?.id ?? null)} /> : undefined}
        className="top-[calc(50%-2.2px)] left-[calc(50%-179.15px)] -translate-x-1/2 -translate-y-1/2"
      />
      <div className={`absolute top-1/2 right-[59px] flex -translate-y-1/2 flex-col ${rooms.length > 4 ? 'gap-[14px]' : 'gap-[26px]'}`}>
        {rooms.map((r) => (
          <RoomCard key={r.id} room={r} onClick={() => onRoom(r)} detail={cardState(r) === 'danger' || cardState(r) === 'attention' ? cardReading(r) : null} />
        ))}
        {!rooms.length && <p className="w-[295px] text-[15px] leading-5 text-muted">{link.connected ? 'No rooms yet. Add a bird from Birds.' : 'Waiting for the hub…'}</p>}
      </div>
      {wifiLost && (
        <div className="absolute top-[533px] left-[95px] flex h-11 w-[706px] items-center gap-[10px] pl-12 text-[13.5px] leading-[18px]">
          <Icon name="warning" size={18} className="text-elevated" />
          <span className="font-semibold text-ink">Wi-Fi disconnected</span>
          <span className="ml-[10px] text-muted">Alarms still sound on the hub. Phone alerts are paused.</span>
          <button onClick={onWifi} className="ml-[10px] h-10 font-semibold text-ink">
            Reconnect
          </button>
        </div>
      )}
    </div>
  )
}
