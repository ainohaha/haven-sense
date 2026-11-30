import { useEffect, useRef, useState } from 'react'
import type { HubRoom } from '../../hub'
import type { ScreenProps } from '../routes'
import { BackLink, Button, timeOf } from '../ui'
import { DEMO_PHOTO, demoRoom } from './room.demo'
import { airLines } from '../airText'
import { C, fmt, humidityNote, meta, ORDER, tileStatus } from './sensorMeta'

// Room: Kid's bedroom live 112:3204 · Bird offline 112:2720.
// Left: name, live status with temperature and humidity, the camera. Right: six sensor tiles.

function Feed({ room, demo, offline, setPrivacy, onReconnect }: {
  room: HubRoom
  demo: boolean
  offline: boolean
  setPrivacy: ScreenProps['link']['setPrivacy']
  onReconnect: () => void
}) {
  const src = demo ? DEMO_PHOTO : room.privacy ? null : room.streamUrl
  const [state, setState] = useState<'loading' | 'live' | 'error'>('loading')
  const [busy, setBusy] = useState(false)
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => setState('loading'), [src])
  // an MJPEG stream may never fire "load" (the Pi's browser doesn't), so watch for the first frame
  useEffect(() => {
    if (!src || state !== 'loading') return
    const t = window.setInterval(() => {
      if ((img.current?.naturalWidth ?? 0) > 0) setState('live')
    }, 400)
    return () => window.clearInterval(t)
  }, [src, state])

  const privacy = async () => {
    if (!room.cameraDevice) return
    setBusy(true)
    await setPrivacy(room.cameraDevice, !room.privacy)
    setBusy(false)
  }

  let note: string | null = null
  if (!offline) {
    if (room.privacy) note = 'Privacy mode is on. Gas detection is still running.'
    else if (!room.streamUrl && !demo) note = room.camera ? 'The camera is not streaming' : 'No camera in this room'
    else if (state === 'loading' && !demo) note = 'Connecting to the camera…'
    else if (state === 'error') note = 'Camera not reachable'
  }

  return (
    <div className="relative min-h-0 w-full flex-1 overflow-hidden rounded-lg bg-[#e9ebe5]">
      {src && state !== 'error' && (
        <img
          ref={img}
          key={src}
          src={src}
          alt={`${room.name} camera`}
          onLoad={() => setState('live')}
          onError={() => setState('error')}
          className={`absolute inset-0 size-full object-cover ${offline ? 'opacity-30' : ''}`}
        />
      )}
      {offline && <div className="absolute inset-0 bg-black/30" />}

      {!offline && room.plume && (
        <span
          className="absolute top-3 left-3 rounded-sm bg-card px-[10px] py-[6px] text-[12.5px] leading-4 font-semibold shadow-lift"
          style={{ color: room.level === 'danger' ? C.danger : C.elevatedText }}
        >
          {room.level === 'danger' ? 'Gas plume detected' : 'Possible gas, sensors normal'}
        </span>
      )}

      {note && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
          <p className="max-w-[240px] text-[14px] leading-[19px] text-muted">{note}</p>
          {state === 'error' && (
            <Button variant="ghost" onClick={() => setState('loading')}>
              Try again
            </Button>
          )}
        </div>
      )}

      {offline && (
        <div className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-[3px] rounded-[13px] bg-bg px-[17px] py-[13px] whitespace-nowrap">
          <p className="text-[15px] leading-[19.4px] font-semibold text-ink">Bird disconnected</p>
          <Button variant="ghost" onClick={onReconnect} className="-my-[11px] h-10 font-bold underline" >
            <span style={{ color: C.secondary }}>Reconnect</span>
          </Button>
        </div>
      )}

      {/* camera privacy: only where the hub can switch it (a gas node with a camera) */}
      {!offline && room.cameraDevice && (
        <div className="absolute right-3 bottom-3">
          <Button onClick={privacy} disabled={busy} className="h-10 px-3 text-[12.5px]">
            {room.privacy ? 'Show camera' : 'Privacy'}
          </Button>
        </div>
      )}
    </div>
  )
}

function Tile({ room, k, offline, onClick }: { room: HubRoom; k: string; offline: boolean; onClick: () => void }) {
  const mm = meta(k)
  const card = room.metrics.find((x) => x.key === k)
  const st = tileStatus(room, k)
  const v = offline ? null : card?.value ?? null
  const fill = offline || !card ? 0 : Math.max(17, Math.min(100, card.fill)) // the design's shortest fill is 17%
  const color = card?.color ?? mm.tile
  return (
    <button
      onClick={onClick}
      className="flex h-[151px] w-[215px] flex-col items-start gap-[3.6px] rounded-[14.5px] bg-card px-[16.3px] pt-[10px] text-left shadow-lift"
    >
      <span className="text-[18.6px] leading-[21.8px] font-semibold tracking-[-0.093px] whitespace-nowrap text-ink">{mm.name}</span>
      <span className="text-[10px] leading-[10.9px] whitespace-nowrap" style={{ color: C.secondary }}>
        {mm.chem}
      </span>
      <span className="flex items-baseline gap-[5.4px] whitespace-nowrap text-ink">
        <span className="text-[40.8px] leading-[47.2px] font-semibold tracking-[-0.408px]">{v == null ? 'n/a' : fmt(v, k)}</span>
        <span className="text-[9px] leading-[10.9px] opacity-70">{mm.unit}</span>
      </span>
      <span
        className="relative h-[17.9px] w-[180.8px] overflow-hidden rounded-[9px]"
        style={{ background: C.track, boxShadow: 'inset 0.9px 0.9px 12.7px rgba(0,0,0,0.15)' }}
      >
        {fill > 0 && (
          <span
            className="absolute inset-y-0 left-0 rounded-l-[9px]"
            style={{ width: `${fill}%`, background: `linear-gradient(to right, ${color}, ${color}00)` }}
          />
        )}
      </span>
      <span className="pt-[2.7px]">
        <span className={`block text-[11.3px] leading-[12.7px] whitespace-nowrap ${st.band === 'elevated' || st.band === 'danger' ? 'font-semibold' : 'font-medium'}`} style={{ color: st.color }}>
          {st.text}
        </span>
      </span>
    </button>
  )
}

export function Room(props: ScreenProps & { roomId: string }) {
  const { link, go, demo, roomId } = props
  const room = demoRoom(link.rooms.find((r) => r.id === roomId))
  const back = <BackLink label="Back" onClick={() => go({ name: 'home' })} />

  if (!room) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col pt-5 pl-[31px]">
        {back}
        <p className="pt-6 text-[15px] leading-5 text-muted">{link.connected ? 'This room is not on the hub any more.' : 'Waiting for the hub…'}</p>
      </div>
    )
  }

  const offline = room.level === 'unknown'
  const climate = [room.temp != null ? `${(room.temp * 9 / 5 + 32).toFixed(1)} °F` : null, room.humidity != null ? `${Math.round(room.humidity)}% Humidity` : null]
    .filter(Boolean)
    .join(' | ')
  const keys = ORDER.filter((k) => room.metrics.some((x) => x.key === k))
  const humid = humidityNote(room)
  const air = airLines(room, link.rooms) // measured only

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col pt-[21.5px] pr-[39.7px] pl-[31px]">
      {back}
      <div className="flex items-start justify-between pt-[13.2px]">
        <div className="flex h-[489.2px] w-[341.3px] flex-col gap-[15px]">
          <div className="flex flex-col gap-[10px]">
            <h1 className="font-title text-[23.9px] leading-[27.9px] font-bold whitespace-nowrap text-ink">{room.name}</h1>
            {offline ? (
              <p className="text-[15px] leading-5 whitespace-nowrap" style={{ color: C.elevatedText }}>
                <span className="font-semibold">Offline</span>
                {room.lastSeen ? ` · Last reading ${timeOf(room.lastSeen)}` : ''}
              </p>
            ) : (
              <div className="flex h-[23.9px] items-center justify-between">
                <div className="flex items-center gap-[13px] pl-[7px]">
                  <span className="size-[10px] rounded-full" style={{ background: C.clear, boxShadow: `0 0 0 5px ${C.clear}38` }} />
                  <p className="text-[15px] leading-5 font-semibold whitespace-nowrap" style={{ color: C.clearText }}>
                    {room.streamUrl || demo ? 'Live feed' : 'Live'}
                  </p>
                </div>
                {climate && (
                  <p className="self-end text-[15px] leading-5 whitespace-nowrap" style={{ color: C.secondary }}>
                    {climate}
                    {humid && <span style={{ color: humid.color }}> · {humid.text}</span>}
                  </p>
                )}
              </div>
            )}
          </div>
          <Feed room={room} demo={demo} offline={offline} setPrivacy={link.setPrivacy} onReconnect={() => go({ name: 'bird', room: room.id })} />
          {!offline && air.length > 0 && (
            <div className="-mt-[4px] flex flex-col gap-[2px] text-[13px] leading-[17px]">
              {air.slice(0, 3).map((l, i) => (
                <p key={i} className="truncate whitespace-nowrap">
                  <span className="font-semibold text-ink">{l.label}</span>
                  <span style={{ color: C.secondary }}> {l.text}</span>
                </p>
              ))}
            </div>
          )}
        </div>

        {room.level === 'none' || !keys.length ? (
          <div className="flex w-[447.8px] flex-col items-start gap-3 pt-[5px]">
            <p className="text-[15px] leading-5 text-muted">No bird in this room yet.</p>
            <Button onClick={() => go({ name: 'addBird' })} icon="plus">
              Add a bird
            </Button>
          </div>
        ) : (
          <div className={`grid grid-cols-[215px_215px] gap-x-[17.9px] gap-y-[15.4px] pt-[5px] ${offline ? 'opacity-30' : ''}`}>
            {keys.map((k) => (
              <Tile key={k} room={room} k={k} offline={offline} onClick={() => go({ name: 'sensor', room: room.id, metric: k })} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
