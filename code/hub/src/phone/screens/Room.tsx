import { useEffect, useRef, useState } from 'react'
import type { HubRoom } from '../../hub'
import { Icon, timeOf } from '../../kiosk/ui'
import { BAND_COLOR, BAND_LABEL, BAND_TEXT, bandOfLevel, C, fmt, humidityNote, meta, ORDER, particleKey, type Band } from '../../kiosk/screens/sensorMeta'
import { airLines } from '../../kiosk/airText'
import { command } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BackLink } from '../ui'
import { DEMO_PHOTO, demoRoom } from './roomDemo'

// Room (Figma 29:2758, Kid's bedroom): back, name with temperature and humidity, the live
// camera picture, and six sensor tiles (2-up). A tile opens that sensor's chart.
// The picture only exists on the home network (the hub relays the camera); the cloud build
// shows a calm note in its place. Offline room: tiles greyed with n/a, like the hub screen.

// Level bar colour of a Clear tile (the design's "Sensor tile/Mobile" fills)
const BAR: Record<string, string> = { ch4_lel: '#fdd107', co: '#ff7919', co2: '#0166f4', voc: '#6c3123', nox: '#8a38f5', pm25: '#2c352e' }

type TileView = { key: string; name: string; chem: string; value: string; unit: string; band: Band | null; status: string; color: string; bar: string; fill: number }

function tileView(room: HubRoom, key: string, offline: boolean): TileView {
  const mm = meta(key)
  const m = room.metrics.find((x) => x.key === key)
  const pk = particleKey(room, key) // PM10 speaks through the Fine particles tile when worse
  const pm = room.metrics.find((x) => x.key === pk)
  const band = offline || !pm ? null : bandOfLevel(pm.level)
  const value = offline || m?.value == null ? 'n/a' : m.unit === '% LEL' ? m.display : fmt(m.value, key)
  const status = offline ? 'Offline' : band ? BAND_LABEL[band] + (pk !== key ? ' · PM10' : '') : m?.status || 'No reading'
  const color = !band || band === 'clear' ? mm.tile : BAND_TEXT[band]
  const bar = band === 'elevated' || band === 'danger' ? BAND_COLOR[band] : BAR[key] ?? mm.tile
  // the design's shortest fill is 28 of 142 px
  const fill = offline || !m || m.value == null ? 0 : Math.max(20, Math.min(100, m.fill))
  return { key, name: mm.name, chem: mm.chem, value, unit: m?.unit === '% LEL' ? m.unit : mm.unit, band, status, color, bar, fill }
}

function Tile({ t, onClick }: { t: TileView; onClick: () => void }) {
  const danger = t.band === 'danger'
  const loud = danger || t.band === 'elevated'
  return (
    <button
      onClick={onClick}
      className="flex min-w-0 flex-1 flex-col items-start gap-[2px] rounded-lg bg-card px-[14px] py-3 text-left"
      style={{
        boxShadow: danger
          ? `0 0 11.2px ${C.danger}, 0 1px 2px #26302a0d, 0 6px 18px #26302a0f`
          : t.band === 'elevated'
            ? `0 0 11.2px ${C.elevated}99, 0 1px 2px #26302a0d, 0 6px 18px #26302a0f`
            : '0 1px 1px #26302a0d, 0 6px 9px #26302a0f',
      }}
    >
      <span className="max-w-full truncate text-[15px] leading-[18px] font-semibold text-ink">{t.name}</span>
      <span className="text-[11px] leading-3 whitespace-nowrap" style={{ color: C.secondary }}>
        {t.chem}
      </span>
      <span className="flex items-baseline gap-[5px] pt-1 whitespace-nowrap text-ink">
        <span className="text-[30px] leading-9 font-semibold tracking-[-0.3px]">{t.value}</span>
        <span className="text-[10px] leading-3 opacity-70">{t.unit}</span>
      </span>
      <span className="block w-full pt-[6px] pb-1">
        <span className="relative block h-[10px] w-full overflow-hidden rounded-[5px]" style={{ background: C.track }}>
          {t.fill > 0 && (
            <span
              className="absolute inset-y-0 left-0 rounded-l-[10px]"
              style={{ width: `${t.fill}%`, background: danger ? `linear-gradient(to right, ${t.bar}, ${t.bar} 75%, ${t.bar}00)` : `linear-gradient(to right, ${t.bar}, ${t.bar}00)` }}
            />
          )}
          <span className="absolute inset-0 rounded-[inherit]" style={{ boxShadow: 'inset 1px 1px 14px rgba(0,0,0,0.15)' }} />
        </span>
      </span>
      <span className={`text-[12.5px] leading-[14px] whitespace-nowrap ${loud ? 'font-bold' : 'font-medium'}`} style={{ color: t.color }}>
        {t.status}
      </span>
    </button>
  )
}

/** The camera slot: the live picture at home, a note anywhere else */
function Feed({ room, demo, offline, link, onReconnect }: { room: HubRoom; demo: boolean; offline: boolean; link: PhoneProps['link']; onReconnect: () => void }) {
  const photo = demo && !room.privacy && room.cameraNote == null // ?demo: the design's photo
  const src = photo ? DEMO_PHOTO : room.privacy ? null : room.streamUrl
  const [state, setState] = useState<'loading' | 'live' | 'error'>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => setState('loading'), [src])
  // an MJPEG stream may never fire "load", so watch for the first frame
  useEffect(() => {
    if (!src || state !== 'loading') return
    const t = window.setInterval(() => {
      if ((img.current?.naturalWidth ?? 0) > 0) setState('live')
    }, 400)
    return () => window.clearInterval(t)
  }, [src, state])

  const local = link.mode === 'local' && !demo
  const togglePrivacy = async () => {
    if (!room.cameraDevice) return
    setBusy(true)
    setError(await command(link, 'privacy', room.cameraDevice, { on: !room.privacy }))
    setBusy(false)
  }

  let note: { title: string; text?: string; icon?: string } | null = null
  if (!offline && !photo) {
    if (room.privacy) note = { title: 'Privacy mode is on', text: 'No picture is shown. Gas detection is still running.', icon: 'proom-eye-off' }
    else if (room.cameraNote === 'home') note = { title: 'Live picture at home', text: 'The camera picture is available on your home Wi-Fi.', icon: 'phone-wifi' }
    else if (!room.streamUrl) note = { title: 'The camera is not streaming' }
    else if (state === 'loading') note = { title: 'Connecting to the camera…' }
    else if (state === 'error') note = { title: 'Camera not reachable' }
  }

  return (
    <div className="relative h-[242px] w-full shrink-0 overflow-hidden rounded-lg bg-[#eceee8]">
      {src && state !== 'error' && (
        <img
          ref={img}
          key={src}
          src={src}
          alt={`${room.name} camera`}
          onLoad={() => setState('live')}
          onError={() => setState('error')}
          className={`absolute inset-0 size-full object-cover ${offline ? 'opacity-30' : ''}`}
          style={{ objectPosition: photo ? '50% 59%' : undefined }}
        />
      )}
      {offline && <div className="absolute inset-0 bg-black/20" />}

      {!offline && room.plume && (
        <span
          className="absolute top-3 left-3 rounded-sm bg-card px-[10px] py-[6px] text-[12.5px] leading-4 font-semibold shadow-lift"
          style={{ color: room.level === 'danger' ? C.danger : C.elevatedText }}
        >
          {room.level === 'danger' ? 'Gas plume detected' : 'Possible gas, sensors normal'}
        </span>
      )}

      {note && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-[6px] px-10 text-center">
          {note.icon && <Icon name={note.icon} size={26} className="mb-1" style={{ color: C.secondary }} />}
          <p className="text-[15px] leading-5 font-semibold text-ink">{note.title}</p>
          {note.text && <p className="max-w-[250px] text-[13px] leading-[18px] text-muted">{note.text}</p>}
          {state === 'error' && !room.privacy && (
            <button onClick={() => setState('loading')} className="h-11 px-4 text-[14px] font-semibold text-ink underline">
              Try again
            </button>
          )}
        </div>
      )}

      {offline && (
        <div className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-[13px] bg-bg px-[17px] pt-3 pb-1 whitespace-nowrap">
          <p className="text-[15px] leading-5 font-semibold text-ink">Bird disconnected</p>
          <button onClick={onReconnect} className="h-10 px-2 text-[14px] leading-5 font-bold underline" style={{ color: C.secondary }}>
            Reconnect
          </button>
        </div>
      )}

      {/* camera privacy: switchable only from the hub's own network */}
      {!offline && local && room.cameraDevice && (
        <div className="absolute right-2 bottom-2 flex flex-col items-end gap-1">
          {error && <span className="rounded-sm bg-card px-2 py-1 text-[11.5px] text-danger shadow-lift">{error}</span>}
          <button onClick={togglePrivacy} disabled={busy} className="flex h-11 items-center px-1 disabled:opacity-50" aria-pressed={room.privacy}>
            <span className="flex h-9 items-center gap-[6px] rounded-full bg-card px-3 text-[13px] leading-4 font-semibold text-ink shadow-lift">
              <Icon name={room.privacy ? 'proom-eye' : 'proom-eye-off'} size={16} />
              {room.privacy ? 'Show camera' : 'Privacy'}
            </span>
          </button>
        </div>
      )}
      {/* privacy state where it cannot be switched (cloud) is in the note above */}
    </div>
  )
}

export function Room(props: PhoneProps & { route: PhoneRoute }) {
  const { link, go, back, demo, route } = props
  const id = route.name === 'room' ? route.room : ''
  const live = link.rooms.find((r) => r.id === id)
  const room = demo ? demoRoom(live) : live

  if (!room) {
    return (
      <div className="flex flex-col gap-[10px] px-5 pt-2">
        <BackLink label="Back" onClick={back} />
        <p className="pt-4 text-[15px] leading-5 text-muted">{link.connected ? 'This room is not on the hub any more.' : 'Connecting to your home…'}</p>
      </div>
    )
  }

  const offline = room.level === 'unknown'
  const climate = [room.temp != null ? `${(room.temp * 9 / 5 + 32).toFixed(1)} °F` : null, room.humidity != null ? `${Math.round(room.humidity)}% Humidity` : null]
    .filter(Boolean)
    .join(' | ')
  const keys = ORDER.filter((k) => room.metrics.some((x) => x.key === k))
  const humid = humidityNote(room)
  const air = airLines(room, link.rooms) // measured only: camera airflow, fresh-air rate, air from other rooms
  const hasCamera = demo || !!room.camera || !!room.streamUrl || !!room.cameraDevice || room.cameraNote != null
  const tiles = keys.map((k) => tileView(room, k, offline))
  const rows: TileView[][] = []
  for (let i = 0; i < tiles.length; i += 2) rows.push(tiles.slice(i, i + 2))

  return (
    <div className="flex flex-col gap-5 px-5 pt-2 pb-4">
      <div className="flex flex-col gap-[10px]">
        <div className="flex">
          <BackLink label="Back" onClick={back} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <h1 className="min-w-0 truncate font-title text-[24px] leading-[28px] font-bold text-ink">{room.name}</h1>
          {offline ? (
            <p className="shrink-0 text-[14px] leading-[18px] whitespace-nowrap" style={{ color: C.elevatedText }}>
              <span className="font-semibold">Offline</span>
              {room.lastSeen ? ` · Last reading ${timeOf(room.lastSeen)}` : ''}
            </p>
          ) : (
            climate && (
              <p className="h-4 shrink-0 text-[14px] leading-[18px] whitespace-nowrap" style={{ color: C.secondary }}>
                {climate}
                {humid && <span style={{ color: humid.color }}> · {humid.text}</span>}
              </p>
            )
          )}
        </div>
      </div>

      {hasCamera && <Feed room={room} demo={demo} offline={offline} link={link} onReconnect={() => go({ name: 'bird', room: room.id })} />}

      {room.level === 'none' || !keys.length ? (
        <p className="text-[15px] leading-5 text-muted">No bird in this room yet. Add one on the hub.</p>
      ) : (
        <div className={`flex flex-col gap-[10px] ${offline ? 'opacity-40 grayscale' : ''}`}>
          {rows.map((row, i) => (
            <div key={i} className="flex gap-3">
              {row.map((t) => (
                <Tile key={t.key} t={t} onClick={() => go({ name: 'sensor', room: room.id, metric: t.key })} />
              ))}
              {row.length === 1 && <div className="flex-1" />}
            </div>
          ))}
        </div>
      )}

      {air.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <p className="text-[11px] leading-[14px] font-medium tracking-[1px] text-muted uppercase">Air movement</p>
          <div className="flex flex-col rounded-lg bg-card px-[14px] py-1 shadow-lift">
            {air.map((l, i) => (
              <div key={i} className={`flex gap-3 py-[10px] text-[14px] leading-[18px] ${i ? 'border-t border-[#e3e1d8]' : ''}`}>
                <span className="w-[72px] shrink-0 font-semibold text-ink">{l.label}</span>
                <span className="min-w-0 flex-1 text-[#66775f]">{l.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
