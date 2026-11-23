import { useEffect, useState } from 'react'
import { usePoll, type Discovered } from '../api'
import { TextField } from '../Keyboard'
import type { ScreenProps } from '../routes'
import { Button, PageTitle } from '../ui'
import { barsOf, BirdsBack, C, Caption, IconPicker, SignalBars, signalWord } from './birdParts'
import { DEMO_STEP, type BirdsSource } from './birds.demo'

// Add a Bird: 1 Plug in 23:1596 · 2 Searching 23:1674 · 3 Name the room 23:1757.
// A Bird is one or two boards (gas + air quality) flashed with the same room id, so the boards
// the hub finds are grouped by the room they report and picked together.

type Group = { key: string; ids: string[]; name: string; rssi: number | null; seen: number; posted: string | null }

function groups(found: (Discovered & { name?: string })[]): Group[] {
  const out = new Map<string, Group>()
  for (const f of found) {
    const key = f.posted_room || f.id
    const g = out.get(key)
    if (g) {
      g.ids.push(f.id)
      if (f.rssi != null) g.rssi = g.rssi == null ? f.rssi : Math.min(g.rssi, f.rssi)
      g.seen = Math.min(g.seen, f.seen_s)
    } else {
      const tag = (f.id.split(/[-_:]/).pop() || f.id).slice(-6).toUpperCase()
      out.set(key, { key, ids: [f.id], name: f.name ?? `Canary ${tag}`, rssi: f.rssi, seen: f.seen_s, posted: f.posted_room })
    }
  }
  return [...out.values()]
}

/** "living_room" -> "Living room" (the room id a Bird was flashed with, as a starting name) */
const roomName = (id: string | null) => {
  if (!id) return ''
  const s = id.replace(/[_-]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : ''
}

export function BirdAdd({ go, demo, src }: ScreenProps & { src: BirdsSource }) {
  const [step, setStep] = useState(demo ? Math.min(3, Math.max(1, DEMO_STEP)) : 1)
  const [picked, setPicked] = useState<Group | null>(null)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('home')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const cancel = () => go({ name: 'birds' })

  // demo straight onto step 3: the found Bird is already picked
  useEffect(() => {
    if (demo && step === 3 && !picked) {
      src.discover().then((r) => {
        const g = groups(r.found)[0]
        if (g) {
          setPicked(g)
          setName(roomName(g.posted))
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const add = async () => {
    if (!picked) return
    setBusy(true)
    setErr(null)
    const e = await src.addBird(picked.ids, name.trim(), icon)
    if (e) {
      setBusy(false)
      return setErr(e)
    }
    const list = await src.birds().catch(() => null)
    const b = list?.birds.find((x) => x.devices.some((d) => picked.ids.includes(d.id)))
    go(b ? { name: 'bird', room: b.room } : { name: 'birds' })
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col justify-between py-[30px] pr-10 pl-[46px]">
      <div className="flex min-h-0 flex-col">
        <BirdsBack onClick={cancel} />
        <div className="flex items-start justify-between pt-7 pl-[2px]">
          <div className="flex flex-col gap-[10px] whitespace-nowrap">
            <PageTitle title="Add a Bird" />
            <p className="text-[15px] leading-5" style={{ color: C.secondary }}>
              Step {step} of 3
            </p>
          </div>
          <div className="flex gap-[6px] pt-3" aria-hidden>
            {[1, 2, 3].map((n) => (
              <span key={n} className="h-1 w-10 rounded-[2px]" style={{ background: n <= step ? 'var(--color-ink)' : C.track }} />
            ))}
          </div>
        </div>
        <div className="pt-[18px]">
          {step === 1 && <PlugIn />}
          {step === 2 && (
            <Search
              src={src}
              picked={picked}
              onPick={(g) => {
                setPicked(g)
                if (!name) setName(roomName(g.posted))
              }}
            />
          )}
          {step === 3 && (
            <div className="flex flex-col">
              <p className="text-[18px] leading-6 font-semibold whitespace-nowrap text-ink">Which room is it in?</p>
              <TextField label="Room name" placeholder="Living room" value={name} onChange={setName} maxLength={40} className="pt-6" />
              <div className="flex flex-col gap-[10px] pt-[26px]">
                <Caption>Icon · 12 to choose from</Caption>
                <IconPicker value={icon} onChange={setIcon} />
              </div>
              {err && <p className="pt-4 text-[13.5px] leading-[18px] text-danger-text">{err}</p>}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-[18px]">
        {step === 1 ? (
          <Button variant="ghost" tone="muted" className="w-[120px]" onClick={cancel}>
            Cancel
          </Button>
        ) : (
          <Button variant="ghost" tone="muted" className="w-[120px]" onClick={() => setStep(step - 1)}>
            Back
          </Button>
        )}
        {step < 3 ? (
          <Button className="w-[120px]" disabled={step === 2 && !picked} onClick={() => setStep(step + 1)}>
            Next
          </Button>
        ) : (
          <Button className="w-[120px]" disabled={!picked || !name.trim() || busy} onClick={add}>
            Add Bird
          </Button>
        )}
      </div>
    </div>
  )
}

function PlugIn() {
  const steps = ['Plug it into an outlet in the room you want to watch', 'Wait for the light to blink green', 'Keep it within 10 m (30 ft) of the hub']
  return (
    <div className="flex flex-col">
      <p className="text-[18px] leading-6 font-semibold whitespace-nowrap text-ink">Plug in the new Canary Bird</p>
      <div className="flex flex-col gap-4 pt-[22px]">
        {steps.map((t, i) => (
          <div key={i} className="flex items-center gap-[14px]">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-[14px] border-[1.5px] border-ink text-[14px] leading-[18px] font-semibold text-ink">{i + 1}</span>
            <span className="text-[16px] leading-[18px] font-medium whitespace-nowrap text-ink">{t}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Search({ src, picked, onPick }: { src: BirdsSource; picked: Group | null; onPick: (g: Group) => void }) {
  const [data, , failed] = usePoll(src.discover, 2000, [src])
  const list = groups(data?.found ?? [])
  useEffect(() => {
    if (list.length && !list.some((g) => g.key === picked?.key)) onPick(list[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])
  return (
    <div className="flex flex-col">
      <p className="text-[18px] leading-6 font-semibold whitespace-nowrap text-ink">Looking for Birds nearby…</p>
      <p className="pt-[6px] text-[14px] leading-[18px] whitespace-nowrap" style={{ color: C.secondary }}>
        This usually takes less than a minute.
      </p>
      <div className="flex flex-col pt-6">
        <Caption className="pb-[6px]">{list.length ? `Found ${list.length} Bird${list.length === 1 ? '' : 's'}` : 'Searching'}</Caption>
        {list.map((g, i) => {
          const on = g.key === picked?.key
          const bars = barsOf(g.rssi)
          return (
            <button
              key={g.key}
              role="radio"
              aria-checked={on}
              onClick={() => onPick(g)}
              className={`flex w-full items-center gap-[14px] border-b py-3 text-left ${i === 0 ? 'border-t' : ''}`}
              style={{ borderColor: C.divider }}
            >
              <span className={`size-[18px] shrink-0 rounded-full bg-white ${on ? 'border-[5px] border-ink' : 'border-[1.5px] border-[#c4c7c0]'}`} />
              <span className="flex min-w-0 flex-1 flex-col gap-[2px] whitespace-nowrap">
                <span className="text-[15.5px] leading-[18px] font-medium text-ink">{g.name}</span>
                <span className="text-[12.5px] leading-4 text-muted">
                  {g.seen < 10 ? 'Found just now' : `Found ${g.seen} s ago`} · {signalWord(bars).toLowerCase()} signal
                </span>
              </span>
              <SignalBars bars={bars} />
            </button>
          )
        })}
        {!list.length && (
          <div className="flex items-center gap-3 border-t border-b py-[14px]" style={{ borderColor: C.divider }}>
            <span className="spin size-4 shrink-0 rounded-full border-[1.75px] border-ink border-t-transparent" />
            <span className="text-[14px] leading-[18px] text-muted">
              {failed ? 'The hub did not answer. Still trying…' : 'No new Birds yet. Check that the light is blinking green.'}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
