import { useEffect, useState, type ReactNode } from 'react'
import { simPower } from '../../sim'
import { usePoll, type Bird, type SelfTestRecord, type SelfTestResult } from '../api'
import { TextField } from '../Keyboard'
import type { ScreenProps } from '../routes'
import { Button, Dialog, Dot, fullDay, Icon, monthDay, PageTitle, timeOf } from '../ui'
import { BirdClip } from './birdClip'
import { BirdsBack, C, Caption, codeOf, dayTime, dbm, IconPicker, joinNames, SENSOR_COLOR, SHEET, STATUS, useToast } from './birdParts'
import { DEMO_CLIP, DEMO_DIALOG, type BirdsSource } from './birds.demo'

// Bird detail: Weak signal 13:851 · Calibration due 24:1946 · Remove confirmation 17:1351 ·
// Self-test running 24:1706 · Self-test complete 24:1822. Rename uses the on-screen keyboard.

type DialogKind = 'remove' | 'rename' | 'selftest' | 'calibrate' | 'clip'

export function BirdDetail({ go, link, demo, src, room }: ScreenProps & { src: BirdsSource; room: string }) {
  const [data, reload, failed] = usePoll(src.birds, 5000, [src])
  const bird = data?.birds.find((b) => b.room === room) ?? null
  const icons = data?.icons
  const demoDialog = demo ? DEMO_DIALOG : null
  const [dialog, setDialog] = useState<DialogKind | null>(
    demoDialog === 'selftest-done' ? 'selftest' : (demoDialog as DialogKind | null),
  )
  const [toast, showToast] = useToast()
  const back = () => go({ name: 'birds' })

  if (!bird) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col pt-[30px] pr-10 pl-[46px]">
        <BirdsBack onClick={back} />
        <p className="pt-10 pl-[2px] text-[15px] leading-5 text-muted">
          {data ? 'This Bird is no longer set up.' : failed ? 'The hub did not answer.' : 'Loading…'}
        </p>
      </div>
    )
  }

  const st = STATUS[bird.status]
  const due = bird.sensors.filter((s) => s.due)
  const camera = demo
    ? DEMO_CLIP ? bird.devices.find((d) => d.kind === 'gas')?.id ?? null : null
    : link.mode === 'local'
      ? link.devices.find((d) => d.kind === 'gas' && d.camera && bird.devices.some((x) => x.id === d.id))?.id ?? null
      : null

  const calibrate = async (keys?: string[]) => {
    const err = await src.calibrate(bird.room, keys)
    reload()
    if (err) return showToast(`Could not calibrate: ${err}`)
    const names = keys ? bird.sensors.filter((s) => keys.includes(s.key)).map((s) => s.label) : null
    showToast(names ? `${joinNames(names)} calibrated` : 'All sensors calibrated')
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col pt-[30px] pr-10 pl-[46px]">
      <BirdsBack onClick={back} />
      <div className="flex items-center justify-between pt-6 pl-[2px]">
        <div className="flex min-w-0 flex-col gap-[10px]">
          <PageTitle title={bird.name} />
          <div className="flex h-5 items-center gap-2 text-[15px] whitespace-nowrap">
            <Dot color={st.dot} />
            <span className="leading-[18px] font-semibold" style={{ color: st.color }}>
              {st.text}
            </span>
            <span className="leading-5" style={{ color: C.secondary }}>
              · {codeOf(bird)}
            </span>
          </div>
        </div>
        {bird.status === 'calibration_due' ? (
          <Button className="w-[120px]" onClick={() => calibrate(due.map((s) => s.key))}>
            Calibrate now
          </Button>
        ) : (
          <Button className="w-[120px]" onClick={() => setDialog('selftest')}>
            Run self-test
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 gap-14 pt-6 pl-[2px]">
        <Health bird={bird} onClip={camera ? () => setDialog('clip') : null} />
        <div className="flex min-w-0 flex-1 flex-col">
          <Caption className="pb-1">Sensors</Caption>
          {bird.sensors.map((s) => (
            <div key={s.key} className="flex h-10 items-center gap-[10px] border-b" style={{ borderColor: C.divider }}>
              <Dot color={SENSOR_COLOR[s.key] ?? 'var(--color-ink)'} />
              <span className="text-[14.5px] leading-[18px] font-medium whitespace-nowrap text-ink">{s.label}</span>
              <span className="min-w-0 flex-1 text-[12.5px] leading-4 text-muted">{s.chem}</span>
              <span className="text-[12.5px] leading-4 whitespace-nowrap text-muted">
                {s.calibrated == null ? 'Not calibrated' : `${s.due ? 'Last calibrated' : 'Calibrated'} ${monthDay(s.calibrated)}`}
              </span>
              <span className="w-10 text-right text-[13px] leading-[18px] font-semibold" style={{ color: s.due ? C.elevatedText : C.clearText }}>
                {s.due ? 'Due' : 'OK'}
              </span>
            </div>
          ))}
          <div className="flex items-center gap-[18px] pt-[14px]">
            <Button variant="ghost" className="w-[120px] px-0!" onClick={() => setDialog('calibrate')}>
              Calibrate sensors
            </Button>
            <Button variant="ghost" tone="muted" className="w-[120px] px-0!" onClick={() => setDialog('rename')}>
              Rename
            </Button>
            <Button variant="ghost" tone="danger" className="w-[120px] px-0!" onClick={() => setDialog('remove')}>
              Remove Bird
            </Button>
          </div>
        </div>
      </div>

      {toast}
      {dialog === 'remove' && (
        <Confirm
          title={`Remove ${bird.name} Bird?`}
          action="Remove Bird"
          danger
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            const err = await src.removeBird(bird.room)
            if (err) return err
            go({ name: 'birds' })
            return null
          }}
        >
          {bird.code ? `Canary ${bird.code}` : 'This Bird'} will stop monitoring the {bird.name}. Its readings stay in History, and you can add it back anytime from Birds.
        </Confirm>
      )}
      {dialog === 'calibrate' && (
        <Confirm
          title="Calibrate all sensors?"
          action="Calibrate"
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            setDialog(null)
            await calibrate()
            return null
          }}
        >
          Do this with fresh air in the {bird.name.toLowerCase()}, with nothing cooking, burning or sprayed nearby. Haven records today as each sensor’s calibration date.
        </Confirm>
      )}
      {dialog === 'rename' && (
        <Rename
          bird={bird}
          icons={icons}
          onCancel={() => setDialog(null)}
          onSave={async (name, icon) => {
            const err = await src.renameRoom(bird.room, name, icon)
            if (err) return err
            setDialog(null)
            reload()
            showToast('Room renamed')
            return null
          }}
        />
      )}
      {dialog === 'selftest' && (
        <SelfTest
          bird={bird}
          src={src}
          freezeAt={demoDialog === 'selftest' ? 3 : undefined}
          onClose={() => {
            setDialog(null)
            reload()
          }}
          onCalibrate={(keys) => {
            setDialog(null)
            calibrate(keys)
          }}
        />
      )}
      {dialog === 'clip' && camera && <BirdClip deviceId={camera} birdName={bird.name} demo={demo} onClose={() => setDialog(null)} />}
    </div>
  )
}

// ---------------------------------------------------------------- left column

function notice(b: Bird): { caption: string | null; text: string } | null {
  if (b.status === 'offline') {
    const seen = Math.max(0, ...b.devices.map((d) => d.last_seen ?? 0))
    return {
      caption: 'Connection',
      text: `${seen ? `The Bird stopped reporting ${dayTime(seen)}.` : 'The Bird is not reporting.'} Check that it is plugged in and within reach of your Wi-Fi.`,
    }
  }
  if (b.status === 'weak') {
    const back = b.last_offline?.[1]
    const when = back ? (Date.now() / 1000 - back < 86400 ? timeOf(back) : dayTime(back)) : null
    return {
      caption: null,
      text: `${when ? `Signal has been weak since the Bird reconnected at ${when}.` : 'The Bird’s Wi-Fi signal is weak.'} Move it closer to the hub or add a Wi-Fi extender.`,
    }
  }
  if (b.status === 'calibration_due') {
    const due = b.sensors.filter((s) => s.due)
    const since = Math.min(...due.map((s) => s.calibrated ?? Infinity))
    return {
      caption: 'Maintenance',
      text: `${joinNames(due.map((s) => s.label))} ${due.length > 1 ? 'haven’t' : 'hasn’t'} been calibrated${Number.isFinite(since) ? ` since ${monthDay(since)}` : ''}. Calibrating keeps readings accurate: do it with fresh air in the room.`,
    }
  }
  return null
}

function firmware(b: Bird) {
  const fws = [...new Set(b.devices.map((d) => d.fw).filter((f): f is string => !!f))]
  if (!fws.length) return b.firmware ?? 'Unknown'
  if (fws.length === 1 && b.devices.every((d) => d.fw)) return `${fws[0]} · up to date`
  return fws.join(' / ')
}

function Health({ bird: b, onClip }: { bird: Bird; onClip: (() => void) | null }) {
  const n = notice(b)
  const offline = b.status === 'offline'
  const rows: [string, string][] = [
    ['Signal', b.bars == null || b.rssi == null ? 'No signal' : `${b.bars} of 4 bars · ${dbm(b.rssi)}`],
    // simulated until the birds report a battery level (src/sim.ts)
    ['Battery', `${Math.round(b.battery ?? simPower(b.room).pct)}%`],
    ['Last offline', offline ? 'Offline now' : b.last_offline ? `${dayTime(b.last_offline[0])} – ${dayTime(b.last_offline[1])}` : 'None in the last 30 days'],
    ['Firmware', firmware(b)],
    ['Installed', b.installed ? fullDay(b.installed) : 'Unknown'],
  ]
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {n?.caption && <Caption className="pb-3">{n.caption}</Caption>}
      {n && (
        <div className="flex gap-3 pb-4">
          <Icon name="warning" size={18} className="text-elevated" />
          <p className="min-w-0 flex-1 text-[14px] leading-[21px]" style={{ color: C.secondary }}>
            {n.text}
          </p>
        </div>
      )}
      {rows.map(([k, v]) => (
        <div key={k} className="flex h-10 items-center border-b leading-[18px]" style={{ borderColor: C.divider }}>
          <span className="w-[120px] shrink-0 text-[14px]" style={{ color: C.secondary }}>
            {k}
          </span>
          <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium text-ink">{v}</span>
        </div>
      ))}
      {onClip && (
        <Button variant="ghost" tone="muted" className="mt-3 -ml-4 self-start" onClick={onClip}>
          Record test clip
        </Button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- dialogs

function Confirm({
  title, children, action, danger, onCancel, onConfirm,
}: {
  title: string
  children: ReactNode
  action: string
  danger?: boolean
  onCancel: () => void
  onConfirm: () => Promise<string | null>
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  return (
    <Dialog onClose={onCancel} width={460} className={SHEET}>
      <div className="flex flex-col gap-[10px] px-[30px] pt-7 pb-6">
        <p className="text-[22px] leading-7 font-semibold text-ink">{title}</p>
        <p className="text-[15px] leading-5" style={{ color: C.secondary }}>
          {children}
        </p>
        {err && <p className="text-[13.5px] leading-[18px] text-danger-text">{err}</p>}
        <div className="flex items-center justify-end gap-[18px] pt-4">
          <Button variant="ghost" tone="muted" className="w-[120px]" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            tone={danger ? 'danger' : 'neutral'}
            className="w-[120px]"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              const e = await onConfirm()
              setBusy(false)
              setErr(e)
            }}
          >
            {action}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function Rename({ bird, icons, onCancel, onSave }: {
  bird: Bird
  icons?: string[]
  onCancel: () => void
  onSave: (name: string, icon: string) => Promise<string | null>
}) {
  const [name, setName] = useState(bird.name)
  const [icon, setIcon] = useState(bird.icon)
  const [typing, setTyping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const ok = name.trim().length > 0
  return (
    // while the keyboard is up, the dialog moves into the space above it
    <Dialog onClose={onCancel} width={480} className={`${SHEET} transition-transform duration-150 ${typing ? '-translate-y-[118px]' : ''}`}>
      <div className="flex flex-col px-[30px] pt-[26px] pb-[22px]">
        <p className="text-[22px] leading-7 font-semibold text-ink">Rename room</p>
        <p className="pt-1 text-[14px] leading-[18px]" style={{ color: C.secondary }}>
          {codeOf(bird)} keeps watching the same room.
        </p>
        <TextField label="Room name" value={name} onChange={setName} maxLength={40} onEditing={setTyping} className="pt-6" />
        {!typing && (
          <div className="flex flex-col gap-[10px] pt-[26px]">
            <Caption>Icon</Caption>
            <IconPicker value={icon} onChange={setIcon} icons={icons} />
          </div>
        )}
        {err && <p className="pt-3 text-[13.5px] leading-[18px] text-danger-text">{err}</p>}
        <div className="flex items-center justify-end gap-[18px] pt-6">
          <Button variant="ghost" tone="muted" className="w-[120px]" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            className="w-[120px]"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true)
              const e = await onSave(name.trim(), icon)
              setBusy(false)
              setErr(e)
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const RESULT: Record<SelfTestResult['result'], { text: string; color: string; icon: string }> = {
  passed: { text: 'Passed', color: C.clearText, icon: 'check' },
  needs_calibration: { text: 'Needs calibration', color: C.elevatedText, icon: 'warning' },
  no_reading: { text: 'No reading', color: 'var(--color-danger-text)', icon: 'warning' },
  warming: { text: 'Warming up', color: 'var(--color-muted)', icon: 'warning' },
}
const ICON_COLOR: Record<SelfTestResult['result'], string> = {
  passed: C.clearText, needs_calibration: 'var(--color-elevated)', no_reading: 'var(--color-danger)', warming: 'var(--color-muted)',
}

function summary(rec: SelfTestRecord) {
  const by = (r: SelfTestResult['result']) => rec.results.filter((x) => x.result === r).map((x) => x.label)
  if (rec.passed === rec.total) return `All ${rec.total} sensors passed.`
  const parts = [`${rec.passed} of ${rec.total} sensors passed.`]
  const cal = by('needs_calibration')
  const none = by('no_reading')
  const warm = by('warming')
  if (cal.length) parts.push(`${joinNames(cal)} need${cal.length === 1 ? 's' : ''} calibration.`)
  if (none.length) parts.push(`${joinNames(none)} gave no reading.`)
  if (warm.length) parts.push(`${joinNames(warm)} ${warm.length === 1 ? 'is' : 'are'} still warming up.`)
  return parts.join(' ')
}

/** Self-test: the hub answers at once; the dialog walks through the sensors about 1 s each */
function SelfTest({ bird, src, freezeAt, onClose, onCalibrate }: {
  bird: Bird
  src: BirdsSource
  freezeAt?: number // demo: hold the animation on this sensor (24:1706)
  onClose: () => void
  onCalibrate: (keys: string[]) => void
}) {
  const sensors = bird.sensors
  const total = sensors.length
  const [rec, setRec] = useState<SelfTestRecord | null | undefined>(undefined)
  const [i, setI] = useState(freezeAt ?? (DEMO_DIALOG === 'selftest-done' ? total : 0))
  useEffect(() => {
    let live = true
    src.selftest(bird.room).then((r) => live && setRec(r))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (freezeAt != null || i >= total || (rec === undefined && i > 0)) return
    const t = window.setTimeout(() => setI((x) => x + 1), 1000)
    return () => window.clearTimeout(t)
  }, [i, rec, freezeAt, total])

  const done = i >= total && rec !== undefined
  const result = (key: string) => rec?.results.find((r) => r.key === key)?.result ?? 'no_reading'
  const needCal = rec ? rec.results.filter((r) => r.result === 'needs_calibration').map((r) => r.key) : []

  return (
    <Dialog onClose={done ? onClose : undefined} width={480} className={SHEET}>
      <div className="flex flex-col px-[30px] pt-[26px] pb-[22px]">
        <p className="text-[22px] leading-7 font-semibold text-ink">{done ? 'Self-test complete' : 'Running self-test…'}</p>
        <p className="pt-1 pb-[14px] text-[14px] leading-[18px]" style={{ color: C.secondary }}>
          {done
            ? rec ? summary(rec) : 'The hub did not answer. Try again in a moment.'
            : `${codeOf(bird)} · a few seconds. The alarm may chirp once.`}
        </p>
        {!done && (
          <div className="pb-[10px]">
            <div className="h-[6px] overflow-hidden rounded-[3px]" style={{ background: C.track }}>
              <div className="h-full rounded-[3px] bg-ink transition-[width] duration-700 ease-out" style={{ width: `${(Math.min(i + 0.3, total) / total) * 100}%` }} />
            </div>
          </div>
        )}
        {sensors.map((s, j) => {
          const state = done || j < i ? 'result' : j === i ? 'testing' : 'waiting'
          const r = result(s.key)
          const look = RESULT[r]
          return (
            <div key={s.key} className="flex items-center gap-3 py-2">
              <span className="flex size-5 shrink-0 items-center justify-center">
                {state === 'result' && rec !== null && <Icon name={look.icon} size={18} style={{ color: ICON_COLOR[r] }} />}
                {state === 'testing' && <span className="spin size-4 rounded-full border-[1.75px] border-ink border-t-transparent" />}
                {state === 'waiting' && <span className="size-[14px] rounded-full border-[1.5px]" style={{ borderColor: '#d9dad3' }} />}
              </span>
              <Dot color={SENSOR_COLOR[s.key] ?? 'var(--color-ink)'} />
              <span className={`min-w-0 flex-1 text-[14.5px] leading-[18px] font-medium ${state === 'waiting' ? 'text-muted' : 'text-ink'}`}>{s.label}</span>
              <span className="text-[13px] leading-[18px] font-semibold whitespace-nowrap" style={{ color: state === 'result' ? (rec ? look.color : 'var(--color-muted)') : state === 'testing' ? 'var(--color-ink)' : C.faint }}>
                {state === 'result' ? (rec ? look.text : 'Not tested') : state === 'testing' ? 'Testing…' : 'Waiting'}
              </span>
            </div>
          )
        })}
        <div className="flex items-center justify-end gap-[18px] pt-4">
          {!done && (
            <Button tone="muted" className="w-[120px]" onClick={onClose}>
              Cancel test
            </Button>
          )}
          {done && needCal.length > 0 && (
            <>
              <Button variant="ghost" tone="muted" className="w-[120px]" onClick={onClose}>
                Done
              </Button>
              <Button className="w-[120px]" onClick={() => onCalibrate(needCal)}>
                Calibrate now
              </Button>
            </>
          )}
          {done && !needCal.length && (
            <Button className="w-[120px]" onClick={onClose}>
              Done
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
