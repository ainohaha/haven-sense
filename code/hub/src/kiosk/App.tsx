import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHubConnection, type HubRoom } from '../hub'
import { alertGas, metricValue, useTrends, type AlertGas } from './alerts'
import { api, usePoll, type Settings } from './api'
import { DEMO, DEMO_METRIC, DEMO_NORMAL, DEMO_ROOM, DEMO_SCREEN, demoLink } from './demo'
import type { Route, ScreenProps } from './routes'
import { BackToNormal, DangerAlert } from './screens/Alert'
import { Birds } from './screens/Birds'
import { History } from './screens/History'
import { Home } from './screens/Home'
import { Night, Screensaver } from './screens/Idle'
import { Room } from './screens/Room'
import { Sensor } from './screens/Sensor'
import { SettingsScreen } from './screens/Settings'
import { Button, Dialog, Sidebar, type Nav } from './ui'

// The Haven Hub's screen: 1024 x 600 (the Pi's touchscreen), scaled to fit any other window.

const W = 1024
const H = 600

function useFit() {
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / W, window.innerHeight / H))
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return scale
}

function navOf(r: Route): Nav {
  if (r.name === 'history') return 'history'
  if (r.name === 'birds' || r.name === 'bird' || r.name === 'addBird') return 'birds'
  if (r.name === 'settings') return 'settings'
  return 'home'
}

function initialRoute(): Route {
  if (!DEMO_SCREEN) return { name: 'home' }
  const room = DEMO_ROOM ?? 'kids_bedroom'
  if (DEMO_SCREEN === 'room') return { name: 'room', room }
  if (DEMO_SCREEN === 'sensor') return { name: 'sensor', room, metric: DEMO_METRIC ?? 'co2' }
  if (DEMO_SCREEN === 'bird') return { name: 'bird', room }
  if (['history', 'birds', 'addBird'].includes(DEMO_SCREEN)) return { name: DEMO_SCREEN } as Route
  if (DEMO_SCREEN.startsWith('settings')) return { name: 'settings', section: (DEMO_SCREEN.split(':')[1] as never) || undefined }
  return { name: 'home' }
}

type Cleared = { room: string; gas: AlertGas; since: number }

export default function KioskApp() {
  const scale = useFit()
  const live = useHubConnection(!DEMO)
  const link = useMemo(() => (DEMO ? demoLink(DEMO) : live), [live])
  const [route, setRoute] = useState<Route>(initialRoute)
  const [settings, reloadSettings] = usePoll<Settings>(api.settings, DEMO ? 0 : 30000)
  const [hub] = usePoll(api.hub, DEMO ? 0 : 20000)
  const trend = useTrends()

  // ---- touches and idle (screensaver / night mode)
  const [lastTouch, setLastTouch] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  const touched = useCallback(() => setLastTouch(Date.now()), [])

  // ---- full-screen alerts
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const [cleared, setCleared] = useState<Cleared | null>(
    DEMO === 'normal' ? { room: DEMO_NORMAL.room, gas: DEMO_NORMAL.gas, since: Date.now() / 1000 - 300 } : null,
  )
  const [emergency, setEmergency] = useState<{ room: string | null; contact: string | null; error: string | null } | null>(null)
  const inDanger = useRef(new Map<string, AlertGas>())

  const danger = link.rooms.filter((r) => r.level === 'danger')
  useEffect(() => {
    if (!link.connected) return
    const nowIds = new Set(danger.map((r) => r.id))
    for (const r of danger) inDanger.current.set(r.id, alertGas(r))
    for (const [id, gas] of inDanger.current) {
      if (nowIds.has(id)) continue
      // Out of Danger: a new Danger later shows the alert screen again
      setDismissed((d) => {
        if (!d.has(id)) return d
        const n = new Set(d)
        n.delete(id)
        return n
      })
      const r = link.rooms.find((x) => x.id === id)
      if (!r) inDanger.current.delete(id)
      else if (r.level === 'clear') {   // Fair still has some gas: wait for Clear before saying it is safe
        // back to normal (often via Attention first): show the all-clear screen once
        inDanger.current.delete(id)
        setCleared({ room: id, gas, since: Date.now() / 1000 })
      }
    }
    if (danger.length) setCleared(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.rooms, link.connected])

  const takeover: HubRoom | null = danger.find((r) => !dismissed.has(r.id)) ?? null
  const clearedRoom = cleared ? link.rooms.find((r) => r.id === cleared.room) ?? null : null

  const go = useCallback((r: Route) => {
    setRoute(r)
    setLastTouch(Date.now())
  }, [])

  const dismiss = (id: string) => setDismissed((d) => new Set(d).add(id))

  const askEmergency = async (room: string | null) => {
    if (DEMO) return setEmergency({ room, contact: null, error: null })
    const err = await api.emergency(room)
    setEmergency({ room, contact: settings?.alerts.emergency_contact || null, error: err })
  }

  const saveSettings: ScreenProps['saveSettings'] = async (changes) => {
    const err = DEMO ? null : await api.saveSettings(changes)
    reloadSettings()
    return err
  }

  // ---- idle screens
  const display = settings?.display
  const timeout = display?.timeout_s ?? 120
  const idleS = (now - lastTouch) / 1000
  const alerting = !!takeover || !!cleared
  const quiet = (link.overall?.quiet_s ?? 0) > 0
  let idle: 'night' | 'off' | 'saver' | null = null
  if (DEMO === 'night') idle = 'night'
  else if (DEMO === 'saver') idle = 'saver'
  else if (!DEMO && !alerting && timeout > 0 && idleS >= timeout && link.overall?.level !== 'danger') {
    if (quiet && display?.night_mode) idle = display.screen_off_night && link.overall?.level === 'clear' ? 'off' : 'night'
    else if (link.overall?.level === 'clear') idle = 'saver'
  }
  useEffect(() => {
    if (idle) setRoute({ name: 'home' })
  }, [idle])

  const props: ScreenProps = { link, go, settings, saveSettings, hub, demo: !!DEMO }
  const wifiLost = DEMO === 'wifi' || (!DEMO && !!hub && !hub.internet && !hub.wifi.connected)

  let screen
  switch (route.name) {
    case 'room':
      screen = <Room {...props} roomId={route.room} />
      break
    case 'sensor':
      screen = <Sensor {...props} roomId={route.room} metric={route.metric} />
      break
    case 'history':
      screen = <History {...props} />
      break
    case 'birds':
    case 'bird':
    case 'addBird':
      screen = <Birds {...props} route={route} />
      break
    case 'settings':
      screen = <SettingsScreen {...props} section={route.section ?? 'alerts'} />
      break
    default:
      screen = (
        <Home
          link={link}
          wifiLost={wifiLost}
          onRoom={(r) => go({ name: 'room', room: r.id })}
          onEmergency={askEmergency}
          onWifi={() => go({ name: 'settings', section: 'wifi' })}
        />
      )
  }

  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden bg-[#e6e8e3]">
      <div
        className="relative shrink-0 overflow-hidden bg-bg"
        style={{ width: W, height: H, transform: `scale(${scale})` }}
        onPointerDownCapture={touched}
      >
        <div className="flex h-full w-full">
          <Sidebar active={navOf(route)} onNav={(n) => go(n === 'settings' ? { name: 'settings' } : { name: n })} />
          {screen}
        </div>

        {takeover && (
          <DangerAlert
            room={takeover}
            trend={trend(`${takeover.id}:${alertGas(takeover)}`, metricValue(takeover, alertGas(takeover)).value)}
            onDismiss={() => {
              dismiss(takeover.id)
              go({ name: 'home' })
            }}
            onEmergency={() => askEmergency(takeover.id)}
            onLive={() => {
              dismiss(takeover.id)
              const gas = alertGas(takeover)
              go({ name: 'sensor', room: takeover.id, metric: gas === 'gas' ? 'ch4_ratio' : gas })
            }}
          />
        )}
        {!takeover && cleared && clearedRoom && (
          <BackToNormal
            room={clearedRoom}
            gas={cleared.gas}
            since={cleared.since}
            onDone={() => {
              setCleared(null)
              go({ name: 'home' })
            }}
            onHistory={() => {
              setCleared(null)
              go({ name: 'history' })
            }}
          />
        )}
        {emergency && (
          <Dialog onClose={() => setEmergency(null)} width={440}>
            <div className="flex flex-col gap-2 px-6 pt-6 pb-2">
              <p className="text-[19px] leading-6 font-semibold text-heading">Call 911 from outside</p>
              <p className="text-[13.5px] leading-[19px] text-muted">
                {emergency.error
                  ? 'The hub could not reach your phones. Call 911 yourself from a phone outside the house.'
                  : 'Haven sent an emergency alert to everyone in your household. The hub has no phone line, so call 911 from a phone once you are outside.'}
                {emergency.contact ? ` Emergency contact: ${emergency.contact}.` : ''}
              </p>
            </div>
            <div className="flex justify-end px-4 pt-3 pb-4">
              <Button onClick={() => setEmergency(null)}>OK</Button>
            </div>
          </Dialog>
        )}
        {idle === 'saver' && <Screensaver link={link} onWake={touched} />}
        {(idle === 'night' || idle === 'off') && <Night link={link} off={idle === 'off'} onWake={touched} />}
      </div>
    </div>
  )
}
