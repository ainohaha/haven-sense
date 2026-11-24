import { useState } from 'react'
import { CLOUD } from '../../cloud'
import { dbm, signalWord } from '../../kiosk/screens/birdParts'
import { relDayTime } from '../../kiosk/ui'
import { command } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BackLink, BigButton, PageTitle } from '../ui'
import { fetchBirdExtras, useBirds } from './birdsData'
import { DEMO_BIRD_SHEET } from './birdsDemo'
import { Field, PC, Sheet, useToast } from './settingsUi'

// Bird detail (Figma 71:3748): the room's bird, its power, signal and last self-test, with
// Run self-test and Rename. The real birds are plugged in (no battery, no nest), so the first
// row says "Plugged in" and the subtitle gives the online state and the signal instead.
// In the cloud build a self-test or rename goes to the hub as a command and its result shows on
// the hub; opened from the hub at home it runs at once and the result shows here.

export function Bird({ link, back, demo, route }: PhoneProps & { route: Extract<PhoneRoute, { name: 'bird' }> }) {
  const { birds, reloadExtras } = useBirds(link, demo)
  const found = birds.find((b) => b.room === route.room)
  const [demoName, setDemoName] = useState<string | null>(null)
  const [demoTest, setDemoTest] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(demo && DEMO_BIRD_SHEET === 'rename')
  const [toast, say] = useToast()

  if (!found)
    return (
      <div className="flex flex-col gap-3 px-5 pt-2 pb-6">
        <span className="h-5">
          <BackLink label="Birds" onClick={back} />
        </span>
        <PageTitle>Bird not found</PageTitle>
        <p className="text-[14px] leading-5 text-muted">{link.connected || demo ? 'This bird is no longer set up on the hub.' : 'Connecting to your home…'}</p>
      </div>
    )

  const b = { ...found, name: demoName ?? found.name, lastSelftest: demoTest ?? found.lastSelftest }
  const status = !b.online ? 'Offline' : !b.power.onNest ? 'Off nest · with you' : b.bars != null && b.bars <= 1 ? 'On nest · weak signal' : `On nest${b.power.charging ? ' · charging' : ''}`
  const signal = !b.online
    ? b.lastSeen ? `No signal · last heard ${relDayTime(b.lastSeen)}` : 'No signal'
    : b.rssi != null && b.bars != null ? `${signalWord(b.bars)} · ${dbm(b.rssi)}` : 'Connected'

  const selftest = async () => {
    setBusy(true)
    if (demo) {
      await new Promise((r) => setTimeout(r, 400))
      setDemoTest(Date.now() / 1000)
      setBusy(false)
      return say('Self-test passed: all 6 sensors')
    }
    const err = await command(link, 'selftest', b.room)
    setBusy(false)
    if (err) return say(err, false)
    if (CLOUD) return say('Sent to the hub. The result shows on Haven Hub.')
    // at home the hub ran it at once: read the result back
    reloadExtras()
    try {
      const st = (await fetchBirdExtras())?.get(b.room)?.selftest
      if (st) return say(st.passed === st.total ? `Self-test passed: all ${st.total} sensors` : `Self-test: ${st.passed} of ${st.total} sensors passed`, st.passed === st.total)
    } catch {
      /* the toast below is enough */
    }
    say('Self-test done')
  }

  return (
    <div className="flex flex-col gap-3 px-5 pt-2 pb-6">
      <span className="h-5">
        <BackLink label="Birds" onClick={back} />
      </span>
      <div className="flex flex-col gap-[2px]">
        <PageTitle>{b.name}</PageTitle>
        <p className="text-[14px] leading-[18px]" style={{ color: b.online && (b.bars == null || b.bars > 1) ? PC.secondary : PC.elevatedText }}>
          {`${b.code ? `Canary ${b.code}` : 'Canary bird'} · ${status}`}
        </p>
      </div>
      <div className="flex justify-center">
        <div className="relative h-[144px] w-[176px]">
          <img alt="" src="/haven/plist-bird.svg" className={`absolute top-[34.56px] left-7 h-[75.495px] w-[120.759px] ${b.online ? '' : 'opacity-40'}`} />
        </div>
      </div>
      <div className="flex flex-col">
        <Fact label="Battery" value={`${b.power.pct}% · ${b.power.onNest ? (b.power.charging ? 'charging on nest' : 'on nest') : 'off nest'}`} />
        <Fact label="Signal" value={signal} />
        <Fact label="Last self-test" value={b.lastSelftest ? relDayTime(b.lastSelftest) : 'Run one to check the sensors'} muted={!b.lastSelftest} />
      </div>
      <div className="flex gap-6 pt-1 text-[14px] leading-[18px] font-semibold whitespace-nowrap text-ink">
        <button onClick={selftest} disabled={busy} className="-my-[13px] h-11 disabled:opacity-40">
          {busy ? 'Testing…' : 'Run self-test'}
        </button>
        <button onClick={() => setRenaming(true)} className="-my-[13px] h-11">
          Rename
        </button>
      </div>
      {renaming && (
        <RenameSheet
          current={b.name}
          onClose={() => setRenaming(false)}
          onSave={async (name) => {
            if (demo) {
              setDemoName(name)
              setRenaming(false)
              return say('Renamed')
            }
            const err = await command(link, 'rename', b.room, { name })
            if (err) return say(err, false)
            setRenaming(false)
            say(CLOUD ? 'Sent to the hub. The new name shows in a few seconds.' : 'Renamed')
          }}
        />
      )}
      {toast}
    </div>
  )
}

function Fact({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex min-h-[52px] items-center border-b py-2 leading-[18px]" style={{ borderColor: PC.divider }}>
      <p className="w-[120px] shrink-0 text-[14px]" style={{ color: PC.secondary }}>
        {label}
      </p>
      <p className={`min-w-0 flex-1 text-[14.5px] font-medium ${muted ? 'text-muted' : 'text-ink'}`}>{value}</p>
    </div>
  )
}

function RenameSheet({ current, onClose, onSave }: { current: string; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(current)
  const [saving, setSaving] = useState(false)
  const clean = name.trim()
  return (
    <Sheet title="Rename" onClose={onClose}>
      <form
        className="flex flex-col gap-4 pb-1"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!clean || clean === current) return
          setSaving(true)
          await onSave(clean)
          setSaving(false)
        }}
      >
        <Field id="bird-name" label="Room name" value={name} onChange={setName} autoFocus autoComplete="off" />
        <p className="text-[13px] leading-[18px] text-muted">The room gets this name on the hub, in alerts and on every phone.</p>
        <BigButton className="w-full" disabled={!clean || clean === current || saving}>
          {saving ? 'Saving…' : 'Save'}
        </BigButton>
      </form>
    </Sheet>
  )
}
