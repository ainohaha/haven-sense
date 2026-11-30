import { useEffect, useRef, useState } from 'react'
import { CLOUD } from '../../cloud'
import type { HubRoom } from '../../hub'
import { Icon } from '../../kiosk/ui'
import { backOnNest, markOffNest } from '../../sim'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BigButton, HomeIndicator, IconButton, StatusBar } from '../ui'
import { birdOnline, DEMO_CHIP, flowRoom, methane } from './helpData'

// Find the leak: 1 Lift the bird 30:2813 · 2 Camera 30:2877.
// The birds are mains powered, so step 1 says to carry the bird on its cable. Step 2 shows the
// hub's camera with the plume overlay, which only reaches a phone on the home Wi-Fi (?phone).

type LeakRoute = Extract<PhoneRoute, { name: 'leak' }>

export function Leak(props: PhoneProps & { route: PhoneRoute }) {
  const route = props.route as LeakRoute
  const room = flowRoom(props.link, route.room)
  return route.step === 2 ? <Camera {...props} room={room} /> : <LiftBird {...props} route={route} room={room} />
}

// ---------------------------------------------------------------- step 1

function LiftBird({ go, back, demo, route, room }: PhoneProps & { route: LeakRoute; room: HubRoom | null }) {
  const online = demo || (room ? birdOnline(room) : false)
  const reading = methane(room)
  const name = room?.code ? `Canary ${room.code}` : 'Canary'
  const chip = demo
    ? DEMO_CHIP
    : !room
      ? 'No bird found'
      : !online
        ? `${name} offline`
        : `${name} connected · ${reading ? reading.text : 'warming up'}`
  // Lifting the bird off its nest (simulated until the birds run on batteries)
  useEffect(() => {
    if (!demo && room) markOffNest(room.id)
  }, [demo, room?.id])

  const tips = [
    'Hold the bird out in front of you at chest height',
    'Walk slowly: readings update every second',
    'Methane rises, so check high spots too',
  ]

  return (
    <div className="flex h-full flex-col">
      <StatusBar />
      <div className="flex shrink-0 items-center justify-between px-4">
        <IconButton icon="x" label="Close" onClick={() => { backOnNest(); back() }} />
        <p className="text-[12.5px] leading-4 text-muted">Step 1 of 2</p>
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div className="flex min-h-full flex-col items-center justify-center gap-[60px] px-6 pt-3 pb-2">
          <div className="flex w-full flex-col items-center gap-10">
            <div className="flex flex-col items-center gap-[10px] text-center">
              <Icon name="phelp-bird" w={173.591} h={108.524} className="text-[#748176]" />
              <h1 className="text-[22px] leading-[28px] font-semibold text-ink">Time to leave the nest</h1>
              <p className="max-w-[300px] text-[14px] leading-[18px] text-[#66775f]">
                Use the Canary to track down where the gas is strongest.
              </p>
              <div className="pt-[6px]">
                <p className="flex items-center gap-2 rounded-[20px] bg-sidebar px-[14px] py-[9px] text-[14px] leading-[18px] font-semibold text-ink">
                  <span className={`size-2 shrink-0 rounded-full ${online ? 'bg-clear' : 'bg-faint'}`} />
                  {chip}
                </p>
              </div>
            </div>
            <ol className="flex w-full flex-col gap-3 pt-[18px]">
              {tips.map((t, i) => (
                <li key={i} className="flex items-center gap-3">
                  <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full border-[1.25px] border-ink text-[14px] leading-[18px] font-semibold text-ink">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 text-[14px] leading-[18px] font-medium text-ink">{t}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="flex w-full flex-col items-center gap-1 px-5 pb-1">
            <BigButton tone="quiet" icon="phelp-locate" className="w-full" onClick={() => go({ name: 'leak', room: route.room, step: 2 })}>
              Start camera
            </BigButton>
            <button
              onClick={() => go({ name: 'help', room: route.room })}
              className="flex min-h-11 items-start px-4 pt-[14px] pb-[6px] text-[14px] leading-[18px] font-semibold text-faint underline"
            >
              Help
            </button>
          </div>
        </div>
      </div>
      <HomeIndicator />
    </div>
  )
}

// ---------------------------------------------------------------- step 2

function Camera({ back, demo, room }: PhoneProps & { room: HubRoom | null }) {
  const src = demo ? null : room && !room.privacy ? room.streamUrl : null
  const [state, setState] = useState<'loading' | 'live' | 'error'>('loading')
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

  const reading = methane(room)
  let note: string | null = null
  if (!demo) {
    if (!room) note = 'No room is alerting right now.'
    else if (CLOUD || room.cameraNote === 'home') note = 'The camera view needs your home Wi-Fi. Open Haven from the hub at home to see it.'
    else if (room.privacy) note = 'Privacy mode is on. Gas detection is still running.'
    else if (!room.streamUrl) note = room.camera ? 'The camera is not streaming.' : 'No camera in this room.'
    else if (state === 'error') note = 'Camera not reachable.'
    else if (state === 'loading') note = 'Connecting to the camera…'
  }

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-night">
      {demo && (
        <>
          <img alt="Kid’s bedroom camera" src="/haven/phelp-camera.jpg" className="pointer-events-none absolute inset-0 size-full object-cover" />
          <Glow left={-140} top={380} w={300} h={240} part="outer" inset="-16.67% -13.33%" />
          <Glow left={-80} top={428} w={180} h={144} part="mid" inset="-19.44% -15.56%" />
          <Glow left={36} top={448} w={90} h={72} part="core" inset="-22.22% -17.78%" />
        </>
      )}
      {src && state !== 'error' && (
        // the hub draws the plume overlay; contain keeps the whole (landscape) view on a portrait phone
        <img
          ref={img}
          key={src}
          src={src}
          alt={`${room?.name ?? 'Room'} camera`}
          onLoad={() => setState('live')}
          onError={() => setState('error')}
          className="absolute inset-0 size-full object-contain"
        />
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[170px] bg-gradient-to-b from-black/55 to-transparent" />

      <div className="relative">
        <StatusBar dark />
      </div>
      <div className="relative flex shrink-0 items-center justify-between px-4">
        <IconButton icon="x" label="Close camera" onClick={() => { backOnNest(); back() }} dark />
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-8">
        {note && (
          <div className="flex flex-col items-center gap-3 text-center">
            {CLOUD && <Icon name="phone-wifi" size={28} className="text-white/70" />}
            <p className="max-w-[280px] text-[15px] leading-[21px] text-white/85">{note}</p>
            {state === 'error' && (
              <button onClick={() => setState('loading')} className="min-h-11 px-4 text-[15px] font-semibold text-white underline">
                Try again
              </button>
            )}
          </div>
        )}
      </div>

      {!demo && room && (
        <div className="relative flex shrink-0 justify-center px-5 pb-3">
          <p className="flex max-w-full items-center gap-2 rounded-[20px] bg-card px-[14px] py-[9px] text-[14px] leading-[18px] font-semibold text-ink shadow-lift">
            <span className="size-2 shrink-0 rounded-full" style={{ background: reading ? reading.color : 'var(--color-faint)' }} />
            <span className="truncate">
              {room.plume ? 'Gas plume seen · ' : ''}
              {reading ? `Methane ${reading.text} · ${reading.status}` : birdOnline(room) ? 'Methane warming up' : 'Bird offline'}
            </span>
          </p>
        </div>
      )}
      {!demo && <HomeIndicator dark />}
    </div>
  )
}

/** One layer of the design's orange gas glow (?demo picture) */
function Glow({ left, top, w, h, part, inset }: { left: number; top: number; w: number; h: number; part: string; inset: string }) {
  return (
    <div className="pointer-events-none absolute" style={{ left, top, width: w, height: h }}>
      <div className="absolute" style={{ inset }}>
        <img alt="" src={`/haven/phelp-cloud-${part}.svg`} className="block size-full max-w-none" />
      </div>
    </div>
  )
}
