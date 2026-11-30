import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, usePoll, type Bird, type HubStatus, type Settings } from '../api'
import type { ScreenProps, SettingsSection } from '../routes'
import { Icon, Toggle } from '../ui'
import { PairPhoneDialog } from './pairPhone'
import { DEMO_CAMERA_ROOMS, DEMO_FIRMWARE, DEMO_HUB, DEMO_SETTINGS } from './settingsDemo'
import {
  ChoiceDialog, clock12, ConfirmDialog, Group, InfoDialog, PaneTitle, QuietHoursDialog, Row, SliderRow, TextDialog, ToggleRow, Value,
} from './settingsParts'

// Settings: Alerts 15:939 · Sharing & reports 15:1087 · Display 25:1949 · Wi-Fi & network 25:2080 ·
// Household 25:2213 · Rooms & birds 25:2344 · Software 25:2483 · About 25:2618.
// Every change is saved to the hub straight away (POST /api/settings with just what changed).

type Changes = Parameters<ScreenProps['saveSettings']>[0]

const SECTIONS: { key: SettingsSection; label: string; icon: string }[] = [
  { key: 'alerts', label: 'Alerts', icon: 'settings-bell' },
  { key: 'display', label: 'Display', icon: 'settings-sun' },
  { key: 'sharing', label: 'Sharing & reports', icon: 'settings-share' },
  { key: 'wifi', label: 'Wi-Fi & network', icon: 'settings-wifi' },
  { key: 'household', label: 'Household', icon: 'settings-users' },
  { key: 'rooms', label: 'Rooms & birds', icon: 'settings-home' },
  { key: 'software', label: 'Software', icon: 'settings-refresh' },
  { key: 'about', label: 'About', icon: 'settings-info' },
]

const TIMEOUTS = [
  { value: 30, label: '30 seconds' },
  { value: 60, label: '1 minute' },
  { value: 120, label: '2 minutes' },
  { value: 300, label: '5 minutes' },
  { value: 600, label: '10 minutes' },
  { value: 0, label: 'Never' },
]

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = merge(out[k], v)
  return out as T
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function signalWord(pct: number | null) {
  if (pct == null) return null
  return pct >= 70 ? 'strong' : pct >= 50 ? 'good' : pct >= 30 ? 'fair' : 'weak'
}

/** "1.8.2 on all 4 Birds" / "1.8.2 on 3, 1.8.1 on 1" */
function firmwareLine(birds: { firmware: string | null }[]) {
  const total = birds.length
  if (!total) return 'No birds yet'
  const count = new Map<string, number>()
  for (const b of birds) if (b.firmware) count.set(b.firmware, (count.get(b.firmware) ?? 0) + 1)
  if (!count.size) return 'Version not reported yet'
  const known = [...count.values()].reduce((a, b) => a + b, 0)
  if (count.size === 1) {
    const [v, n] = [...count.entries()][0]
    return n === total ? `${v} on ${total === 1 ? 'your Bird' : `all ${total} Birds`}` : `${v} on ${n} of ${total} Birds`
  }
  const parts = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} on ${n}`)
  return parts.join(', ') + (known < total ? `, ${total - known} not reported` : '')
}

export function SettingsScreen(props: ScreenProps & { section: SettingsSection }) {
  const { demo, link, go, section } = props

  // Changes show at once; the hub's copy replaces them once it has saved and been re-read.
  const [over, setOver] = useState<Changes>({})
  const pending = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const base = demo ? DEMO_SETTINGS : props.settings
  const s: Settings | null = base ? merge(base, over) : null
  const hub: HubStatus | null = demo ? DEMO_HUB : props.hub

  useEffect(() => {
    if (!demo && pending.current === 0) setOver({})
  }, [props.settings, demo])

  const save = useCallback(
    async (changes: Changes) => {
      setOver((o) => merge(o, changes))
      setError(null)
      pending.current++
      const err = await props.saveSettings(changes)
      pending.current--
      if (err) {
        setError(`Could not save: ${err}`)
        if (!demo) setOver({})
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.saveSettings, demo],
  )

  // Birds (firmware, codes, status) from the hub's registry
  const [birdData] = usePoll(() => (demo ? Promise.resolve(null) : api.birds()), demo ? 0 : 15000)
  const birds: Bird[] | null = birdData?.birds ?? null

  const [dialog, setDialog] = useState<ReactNode>(null)
  const close = () => setDialog(null)

  const total = link.overall?.total_birds ?? birds?.length ?? link.rooms.filter((r) => r.level !== 'none').length
  const active =
    link.overall?.active_birds ??
    new Set(link.devices.filter((d) => d.online).map((d) => d.room)).size
  const hubName = s?.hub.name || hub?.name || 'Haven Hub'

  const ctx: PaneCtx = { s: s!, save, hub, props, birds, open: setDialog, close, total, active }

  let pane: ReactNode
  if (!s) pane = <p className="pt-2 text-[14px] leading-5 text-muted">{props.settings === null ? 'Loading settings from the hub…' : ''}</p>
  else if (section === 'alerts') pane = <AlertsPane {...ctx} />
  else if (section === 'display') pane = <DisplayPane {...ctx} />
  else if (section === 'sharing') pane = <SharingPane {...ctx} />
  else if (section === 'wifi') pane = <WifiPane {...ctx} />
  else if (section === 'household') pane = <HouseholdPane {...ctx} />
  else if (section === 'rooms') pane = <RoomsPane {...ctx} />
  else if (section === 'software') pane = <SoftwarePane {...ctx} />
  else pane = <AboutPane {...ctx} />

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col gap-6 overflow-hidden pt-[30px] pr-10 pl-12">
      <header className="flex flex-col gap-1 whitespace-nowrap">
        <h1 className="font-title text-[24px] leading-[28px] font-medium text-ink">Settings</h1>
        <p className="text-[15px] leading-5 text-[#66775f]">
          {hubName} · {total} Canary Bird{total === 1 ? '' : 's'}
        </p>
      </header>
      <div className="flex min-h-0 flex-1 gap-10">
        <nav className="flex w-[200px] shrink-0 flex-col gap-[2px]">
          {SECTIONS.map((c) => {
            const on = c.key === section
            return (
              <button
                key={c.key}
                onClick={() => go({ name: 'settings', section: c.key })}
                aria-current={on ? 'page' : undefined}
                className={`flex h-10 w-[200px] items-center gap-3 rounded-sm pl-3 text-left text-[14.5px] leading-[18px] whitespace-nowrap ${
                  on ? 'bg-sidebar font-semibold text-ink' : 'font-normal text-[#66775f]'
                }`}
              >
                <Icon name={c.icon} size={19} />
                {c.label}
              </button>
            )
          })}
        </nav>
        <section className="min-w-0 [scrollbar-width:none] flex-1 overflow-y-auto pb-6" key={section}>
          {pane}
        </section>
      </div>
      {error && (
        <button onClick={() => setError(null)} className="absolute right-10 bottom-4 h-10 rounded-sm bg-card px-4 text-[13.5px] leading-[18px] font-semibold text-danger-text shadow-lift">
          {error}
        </button>
      )}
      {dialog}
    </div>
  )
}

type PaneCtx = {
  s: Settings
  save: (c: Changes) => void
  hub: HubStatus | null
  props: ScreenProps
  birds: Bird[] | null
  open: (d: ReactNode) => void
  close: () => void
  total: number
  active: number
}

// ---------------------------------------------------------------- Alerts

function AlertsPane({ s, save, hub, open, close }: PaneCtx) {
  const a = s.alerts
  const q = a.quiet_hours
  const cloud = hub?.cloud
  const phones = !cloud ? '…' : !cloud.enabled ? 'Not linked' : 'In the Haven app'
  return (
    <>
      <PaneTitle>Alerts</PaneTitle>
      <Group>Alarm</Group>
      <SliderRow
        title="Alarm volume"
        description="Attention chirps. Danger is always full volume."
        value={a.volume}
        onSave={(volume) => save({ alerts: { volume } })}
      />
      <ToggleRow
        title="Voice announcements"
        description="Says which room and what was detected. Current birds chirp instead."
        on={a.voice}
        onChange={(voice) => save({ alerts: { voice } })}
      />
      <Group>Quiet hours</Group>
      <QuietRow
        on={q.on}
        description={`${clock12(q.start)} – ${clock12(q.end)} · Elevated alerts wait until morning. Danger alarms always sound.`}
        onToggle={(on) => save({ alerts: { quiet_hours: { ...q, on } } })}
        onEdit={() =>
          open(<QuietHoursDialog start={q.start} end={q.end} onClose={close} onSave={(start, end) => save({ alerts: { quiet_hours: { ...q, start, end } } })} />)
        }
      />
      <Group>Who gets notified</Group>
      <Row
        title="Phones"
        description="Push alerts from the Haven app"
        control={<Value text={phones} />}
        onClick={() =>
          open(
            <InfoDialog title="Phones" onClose={close}>
              <p>Phones that get push alerts are added and removed in the Haven app, by the people in your household.</p>
              <p>
                {!cloud
                  ? 'Checking the hub’s link to the Haven app…'
                  : !cloud.enabled
                    ? 'This hub is not linked to the Haven app yet, so phones get no alerts. Alarms still sound on the hub and the birds.'
                    : cloud.online
                      ? 'This hub is linked to the Haven app and online.'
                      : 'This hub is linked to the Haven app but offline right now, so phone alerts are paused. Alarms still sound on the hub and the birds.'}
              </p>
            </InfoDialog>,
          )
        }
      />
      <Row
        title="Emergency contact"
        description="Shown when someone taps Alert emergency services"
        control={<Value text={a.emergency_contact || 'Add contact'} />}
        onClick={() =>
          open(
            <TextDialog
              title="Emergency contact"
              note={<p>A name and phone number, for example a neighbour. The hub shows it with the emergency message and sends it to your phones.</p>}
              label="Name and phone number"
              placeholder="Jordan 555 0142"
              value={a.emergency_contact}
              onClose={close}
              onSave={(emergency_contact) => save({ alerts: { emergency_contact } })}
            />,
          )
        }
      />
    </>
  )
}

/** Quiet hours: the row opens the time picker, the switch turns them on or off */
function QuietRow({ on, description, onToggle, onEdit }: { on: boolean; description: string; onToggle: (v: boolean) => void; onEdit: () => void }) {
  return (
    <div onClick={onEdit} role="button" aria-label="Change quiet hours" className="w-full cursor-pointer">
      <Row
        title="Quiet hours"
        description={description}
        control={
          <span onClick={(e) => e.stopPropagation()} className="-my-[2px] flex h-10 shrink-0 items-center">
            <Toggle on={on} onChange={onToggle} label="Quiet hours" />
          </span>
        }
      />
    </div>
  )
}


// ---------------------------------------------------------------- Display

function DisplayPane({ s, save, open, close }: PaneCtx) {
  const d = s.display
  const timeout = TIMEOUTS.find((t) => t.value === d.timeout_s)?.label ?? `${Math.round(d.timeout_s / 60)} minutes`
  return (
    <>
      <PaneTitle>Display</PaneTitle>
      <Group>Screen</Group>
      <SliderRow
        title="Brightness"
        description="Sets the screen’s backlight. It never goes fully dark."
        value={d.brightness}
        onSave={(brightness) => save({ display: { brightness } })}
      />
      <Row
        title="Screen timeout"
        description="Shows the screensaver after no touches"
        control={<Value text={timeout} />}
        onClick={() =>
          open(<ChoiceDialog title="Screen timeout" options={TIMEOUTS} value={d.timeout_s} onClose={close} onPick={(timeout_s) => save({ display: { timeout_s } })} />)
        }
      />
      <Group>Night</Group>
      <ToggleRow
        title="Night mode during quiet hours"
        description="Dims the screen and shows only the clock and status"
        on={d.night_mode}
        onChange={(night_mode) => save({ display: { night_mode } })}
      />
      <ToggleRow
        title="Turn screen off at night"
        description={d.night_mode ? 'The screen wakes for any alert' : 'Needs night mode. The screen wakes for any alert.'}
        on={d.screen_off_night}
        onChange={(screen_off_night) => save({ display: { screen_off_night } })}
      />
    </>
  )
}

// ---------------------------------------------------------------- Sharing & reports

function SharingPane({ s, save, open, close }: PaneCtx) {
  const sh = s.sharing
  return (
    <>
      <PaneTitle>Sharing &amp; reports</PaneTitle>
      <Group>Gas utility</Group>
      <ToggleRow
        title="Share with your gas utility"
        description="Anonymized gas and CO readings for your neighborhood safety program"
        on={sh.gas_utility}
        onChange={(gas_utility) => save({ sharing: { gas_utility } })}
      />
      <Row
        title="Utility"
        description="Receives alerts and monthly summaries"
        control={<Value text={sh.utility_name || 'Add utility'} />}
        onClick={() =>
          open(
            <TextDialog
              title="Gas utility"
              label="Utility name"
              placeholder="Riverside Gas & Electric"
              value={sh.utility_name}
              onClose={close}
              onSave={(utility_name) => save({ sharing: { utility_name } })}
            />,
          )
        }
      />
      <Group>Reports</Group>
      <ToggleRow
        title="Monthly report"
        description="PDF of the log, emailed on the 1st"
        on={sh.monthly_report}
        onChange={(monthly_report) => save({ sharing: { monthly_report } })}
      />
      <ToggleRow
        title="Technician access"
        description="Let a technician open the log with a one-time code"
        on={sh.technician_access}
        onChange={(technician_access) => save({ sharing: { technician_access } })}
      />
      <Group>Privacy</Group>
      <ToggleRow
        title="Live feed in the app"
        description="Only people in your household can view it"
        on={sh.live_feed_app}
        onChange={(live_feed_app) => save({ sharing: { live_feed_app } })}
      />
    </>
  )
}

// ---------------------------------------------------------------- Wi-Fi & network

function NetworkDialog({ hub, onClose }: { hub: HubStatus | null; onClose: () => void }) {
  const rows: [string, string][] = hub
    ? [
        ['Wi-Fi network', hub.wifi.ssid ?? 'Not connected'],
        ['Signal', hub.wifi.signal == null ? 'Unknown' : `${hub.wifi.signal}%`],
        ['Internet', hub.internet ? 'Connected' : 'No internet'],
        ['IP address', hub.ip ?? 'None'],
        ['Hub name on the network', hub.hostname],
        ['Birds’ network', 'HavenHub, hosted by this hub'],
      ]
    : []
  return (
    <InfoDialog title="Hub network" onClose={onClose}>
      {hub ? (
        <div className="flex flex-col">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-6 border-b border-[#e9e7e0] py-[7px] last:border-0">
              <span>{k}</span>
              <span className="font-medium text-ink">{v}</span>
            </div>
          ))}
        </div>
      ) : (
        <p>Asking the hub…</p>
      )}
      <p>Joining a different Wi-Fi network is not available from this screen yet.</p>
    </InfoDialog>
  )
}

function WifiPane({ s, save, hub, props, open, close, active }: PaneCtx) {
  const w = hub?.wifi
  const strength = signalWord(w?.signal ?? null)
  const desc = !hub
    ? 'Checking…'
    : w?.connected
      ? [hub.internet ? 'Connected' : 'Connected · no internet', strength ? `${strength} signal` : null].filter(Boolean).join(' · ')
      : 'Not connected · alarms still sound on the hub'
  const details = () => open(<NetworkDialog hub={hub} onClose={close} />)
  return (
    <>
      <PaneTitle>Wi-Fi &amp; network</PaneTitle>
      <Group>Hub</Group>
      <Row title="Wi-Fi network" description={desc} control={<Value text={w?.ssid ?? (hub ? 'None' : '…')} />} onClick={details} />
      <Row title="IP address" description="For technicians" control={<Value text={hub?.ip ?? (hub ? 'None' : '…')} />} onClick={details} />
      <Group>Birds</Group>
      <Row
        title="Bird mesh"
        description="Birds join the hub’s own HavenHub Wi-Fi to reach it"
        control={<Value text={`${active} connected`} />}
        onClick={() => props.go({ name: 'birds' })}
      />
      <Group>If Wi-Fi drops</Group>
      <ToggleRow
        title="Keep alarms local"
        description="The hub and Birds still sound alarms without internet"
        on={s.network.keep_local}
        onChange={(keep_local) => save({ network: { keep_local } })}
      />
    </>
  )
}

// ---------------------------------------------------------------- Household

function HouseholdPane({ hub, open, close, props }: PaneCtx) {
  const cloud = hub?.cloud
  const app = !cloud ? '…' : !cloud.enabled ? 'Not set up' : cloud.online ? 'Connected' : 'Offline'
  return (
    <>
      <PaneTitle>Household</PaneTitle>
      <Group>People with access</Group>
      <Row title="People and roles" description="Owners, admins and guests are managed in the Haven app" control={<Value text="In the Haven app" chevron={false} />} />
      <Row
        title="Haven app link"
        description={cloud?.enabled ? 'Phones get alerts and live readings through it' : 'Link the hub to send alerts to phones'}
        control={<Value text={app} chevron={false} />}
      />
      <div className="h-5" />
      <Row
        title="Add a phone"
        description={cloud?.enabled ? 'Show a code the phone scans to join this home, no account needed' : 'Link the hub to the Haven app first'}
        control={<Value text={cloud?.enabled || props.demo ? 'Show code' : 'Not set up'} chevron={!!cloud?.enabled || props.demo} />}
        onClick={cloud?.enabled || props.demo ? () => open(<PairPhoneDialog onClose={close} demo={props.demo} />) : undefined}
        last
      />
    </>
  )
}

// ---------------------------------------------------------------- Rooms & birds

function RoomsPane({ s, props, birds }: PaneCtx) {
  const { link, go, demo } = props
  const rooms: { id: string; name: string; code: string | null; bird: boolean; offline: boolean }[] = birds
    ? birds.map((b) => ({ id: b.room, name: b.name, code: b.code, bird: b.devices.length > 0, offline: b.status === 'offline' && b.devices.length > 0 }))
    : (s.rooms ?? link.rooms).map((r) => {
        const level = link.rooms.find((x) => x.id === r.id)?.level
        return { id: r.id, name: r.name, code: r.code ?? null, bird: demo || level !== 'none', offline: level === 'unknown' }
      })
  return (
    <>
      <PaneTitle>Rooms &amp; birds</PaneTitle>
      <Group>Rooms</Group>
      {rooms.map((r) => {
        const live = link.rooms.find((x) => x.id === r.id)
        const cam = demo ? DEMO_CAMERA_ROOMS.includes(r.id) : !!live?.camera
        const parts = [
          r.bird ? (r.code ? `Canary ${r.code}` : 'Canary Bird') : 'No bird yet',
          r.offline ? 'offline' : null,
          cam ? (live?.privacy ? 'camera in privacy mode' : 'camera on') : null,
        ]
        return (
          <Row
            key={r.id}
            title={r.name.replace(/'/g, '’')}
            description={parts.filter(Boolean).join(' · ')}
            control={<Value text="Edit" />}
            onClick={() => go({ name: 'bird', room: r.id })}
          />
        )
      })}
      {!rooms.length && <p className="py-4 text-[13.5px] leading-[18px] text-muted">No rooms yet.</p>}
      <div className="h-5" />
      <Row title="Add a room" description="Pair a new Canary Bird" control={<Value text="Add" />} onClick={() => go({ name: 'addBird' })} last />
    </>
  )
}

// ---------------------------------------------------------------- Software

function SoftwarePane({ s, save, hub, props, birds, total }: PaneCtx) {
  const version = hub?.version ?? '…'
  const fw = props.demo ? firmwareLine(Array.from({ length: total }, () => ({ firmware: DEMO_FIRMWARE }))) : birds ? firmwareLine(birds.filter((b) => b.devices.length > 0)) : 'Checking…'
  return (
    <>
      <PaneTitle>Software</PaneTitle>
      <div className="flex flex-col gap-1 border-b border-[#e9e7e0] pt-4 pb-[18px]">
        <div className="flex items-center gap-2">
          <span className="size-2 shrink-0 rounded-full bg-clear" />
          <p className="text-[14.5px] leading-[18px] font-medium whitespace-nowrap text-ink">Haven Hub is up to date</p>
        </div>
        <p className="text-[12.5px] leading-4 text-[#66775f]">Version {version}. Alarms stay on while an update installs.</p>
      </div>
      <Group>Installed</Group>
      <Row title="Haven Hub" description={`Version ${version}`} />
      <Row title="Canary Birds" description={fw} control={<Value text="Birds" />} onClick={() => props.go({ name: 'birds' })} />
      <ToggleRow
        title="Automatic updates"
        description="Installs overnight during quiet hours"
        on={s.software.auto_update}
        onChange={(auto_update) => save({ software: { auto_update } })}
      />
    </>
  )
}

// ---------------------------------------------------------------- About

function AboutPane({ s, save, hub, props, open, close }: PaneCtx) {
  const h = s.hub
  const serial = h.serial || hub?.serial
  const [restarting, setRestarting] = useState(false)
  const restart = async () => {
    setRestarting(true)
    const err = props.demo ? null : await api.restart()
    setRestarting(false)
    open(
      <InfoDialog title={err ? 'Could not restart' : 'Restarting'} onClose={close}>
        <p>{err ? `The hub said: ${err}` : 'The hub is restarting. The screen comes back in about a minute.'}</p>
      </InfoDialog>,
    )
  }
  return (
    <>
      <PaneTitle>About</PaneTitle>
      <Group>This hub</Group>
      <Row
        title={h.name || 'Haven Hub'}
        description={serial ? `Serial ${serial}` : 'Serial not set'}
        control={<Value text={`Model ${h.model || hub?.model || 'H1'}`} />}
        onClick={() =>
          open(
            <TextDialog
              title="Hub name"
              note={<p>Shown at the top of Settings and in the Haven app.</p>}
              label="Name"
              value={h.name}
              allowEmpty={false}
              onClose={close}
              onSave={(name) => save({ hub: { name } })}
            />,
          )
        }
      />
      <Row
        title="Support"
        description="Guides, contact and service visits"
        control={<Value text="Get help" />}
        onClick={() =>
          open(
            <InfoDialog title="Support" onClose={close}>
              <p>Help guides are not on the hub screen yet. If you contact Haven, they will ask for:</p>
              <p className="font-medium text-ink">
                Version {hub?.version ?? 'unknown'} · Serial {serial || 'not set'} · IP {hub?.ip ?? 'none'}
              </p>
            </InfoDialog>,
          )
        }
      />
      <Row
        title="Legal & privacy"
        description="How your data is used and stored"
        control={<Value text="View" />}
        onClick={() =>
          open(
            <InfoDialog title="Your data" onClose={close}>
              <p>Readings, alerts and history are stored on this hub, so alarms and History work without internet.</p>
              <p>When the hub is linked to the Haven app, it uploads live readings and alerts so your household can see them on their phones. Camera pictures stay on your home network.</p>
            </InfoDialog>,
          )
        }
      />
      <Group>Reset</Group>
      <Row
        title="Restart hub"
        description="Alarms pause for about a minute"
        control={<Value text="Restart" />}
        onClick={() =>
          open(
            <ConfirmDialog title="Restart the hub?" action="Restart" onClose={close} busy={restarting} onAction={restart}>
              <p>The screen goes dark and alarms pause for about a minute while the hub starts again.</p>
            </ConfirmDialog>,
          )
        }
      />
      <Row
        title="Factory reset"
        tone="danger"
        description="Erases all settings and history from this hub"
        control={<Value text="Reset" />}
        onClick={() =>
          open(
            <InfoDialog title="Factory reset" onClose={close}>
              <p>Factory reset is not available from the screen yet. Your settings, rooms and history are kept.</p>
            </InfoDialog>,
          )
        }
      />
    </>
  )
}
