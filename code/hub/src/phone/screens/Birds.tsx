import { useState } from 'react'
import { SignalBars, signalWord } from '../../kiosk/screens/birdParts'
import { Icon, ROOM_ICON_FILE, RoomIcon } from '../../kiosk/ui'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BigButton, PageTitle } from '../ui'
import { needsAttention, useBirds, type PhoneBird } from './birdsData'
import { DEMO_BIRD_SHEET } from './birdsDemo'
import { PC, Sheet } from './settingsUi'

// Birds (Figma 31:3190): every Canary bird with its signal, then the hub's own state.
// The design's birds run on a battery and sit on a nest; the real ones are plugged in, so the
// row says "Plugged in" where the battery figure was and the line under the name gives the
// online state and the signal. New birds are added on the hub screen: the plus button says so.

export function Birds({ link, go, demo }: PhoneProps & { route: PhoneRoute }) {
  const { birds, wifi } = useBirds(link, demo)
  const [adding, setAdding] = useState(demo && DEMO_BIRD_SHEET === 'add')
  const attention = birds.filter(needsAttention).length
  const summary = !birds.length
    ? link.connected || demo ? 'No birds yet' : 'Connecting…'
    : `${birds.length} Canary bird${birds.length === 1 ? '' : 's'} · ${attention ? `${attention} need${attention === 1 ? 's' : ''} attention` : 'all online'}`

  return (
    <div className="flex flex-col gap-3 px-5 pt-2 pb-6">
      <div className="flex items-center justify-between">
        <div className="flex flex-col gap-[2px] whitespace-nowrap">
          <p className="text-[12.5px] leading-4 text-muted">{summary}</p>
          <PageTitle>Birds</PageTitle>
        </div>
        <button
          aria-label="Add a bird"
          onClick={() => setAdding(true)}
          className="relative flex size-10 items-center justify-center rounded-full bg-card text-ink shadow-lift before:absolute before:-inset-[2px] before:content-['']"
        >
          <Icon name="plus" size={20} />
        </button>
      </div>

      <div className="flex flex-col gap-3">
        {birds.map((b) => (
          <BirdRow key={b.room} bird={b} onClick={() => go({ name: 'bird', room: b.room })} />
        ))}
        {!birds.length && (link.connected || demo) && (
          <p className="py-4 text-[14px] leading-5 text-muted">No birds are set up yet. Add one on the hub screen: Birds, Add bird.</p>
        )}
      </div>

      <HubLine link={link} demo={demo} wifi={wifi} />

      {adding && (
        <Sheet title="Add a bird" onClose={() => setAdding(false)}>
          <div className="flex flex-col gap-4 pb-1">
            <p className="text-[15px] leading-[22px] text-ink">New birds are added on the hub screen, not from the phone.</p>
            <ol className="flex flex-col gap-3 text-[14.5px] leading-5 text-ink">
              {['Plug the new bird in, in the room it will watch.', 'On Haven Hub, open Birds and tap Add bird.', 'Pick the bird the hub found and give the room a name.'].map((t, i) => (
                <li key={i} className="flex gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-sidebar text-[13px] font-semibold">{i + 1}</span>
                  <span className="pt-[2px]">{t}</span>
                </li>
              ))}
            </ol>
            <p className="text-[13px] leading-[18px] text-muted">It shows up here as soon as the hub has added it.</p>
            <BigButton className="mt-1 w-full" onClick={() => setAdding(false)}>
              Got it
            </BigButton>
          </div>
        </Sheet>
      )}
    </div>
  )
}

/** "KB-01 · Online · strong signal" and its colour (orange when the bird needs attention) */
export function birdLine(b: PhoneBird): { text: string; color: string } {
  const code = b.code ?? 'Canary bird'
  if (!b.online) return { text: `${code} · Offline`, color: PC.elevatedText }
  if (!b.power.onNest) return { text: `${code} · Off nest · with you`, color: 'var(--color-fair)' }
  if (b.bars != null && b.bars <= 1) return { text: `${code} · On nest · weak signal`, color: PC.elevatedText }
  return { text: `${code} · On nest${b.power.charging ? ' · charging' : ''}`, color: 'var(--color-muted)' }
}

function BirdRow({ bird, onClick }: { bird: PhoneBird; onClick: () => void }) {
  const line = birdLine(bird)
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 rounded-lg bg-card py-[14px] pr-3 pl-[14px] text-left shadow-lift">
      <span className={`flex size-9 shrink-0 items-center justify-center ${bird.online ? 'text-ink' : 'text-[#a3a8a3]'}`}>
        <BirdIcon icon={bird.icon} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px] whitespace-nowrap">
        <span className="truncate text-[16px] leading-[18px] font-bold text-ink">{bird.name}</span>
        <span className="truncate text-[12.5px] leading-4" style={{ color: line.color }}>
          {line.text}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {(!bird.online || bird.bars != null) && <SignalBars bars={bird.online ? bird.bars : 0} />}
        <span className="text-[12.5px] leading-4 whitespace-nowrap" style={{ color: PC.secondary }}>
          {bird.online ? `${bird.power.pct}%` : 'No signal'}
        </span>
      </span>
      <Icon name="chevron-right" size={18} className="text-[#a3a8a2]" />
    </button>
  )
}

// The four original room icons are 42 px frames stretched over the glyph: drawn at the glyph's
// size in the design (31:3217, 31:3231, 31:3245, 31:3259) they get its proportions back
const GLYPH: Record<string, [number, number]> = { bed: [31.276, 25.956], bear: [29.554, 29.057], kitchen: [23.527, 29.239], utility: [25.438, 27.958] }

export function BirdIcon({ icon }: { icon: string }) {
  const g = GLYPH[icon]
  if (!g) return <RoomIcon icon={icon} size={31.243} />
  return <Icon name={ROOM_ICON_FILE[icon]} w={g[0]} h={g[1]} style={{ maskSize: '100% 100%', WebkitMaskSize: '100% 100%' }} />
}

function HubLine({ link, demo, wifi }: { link: PhoneProps['link']; demo: boolean; wifi: string | null }) {
  let dot = 'var(--color-clear)'
  let text = `Haven Hub online${wifi ? ` · ${wifi}` : ''}`
  if (!demo && link.hubSilentS != null) {
    dot = 'var(--color-elevated)'
    text = `Haven Hub not reporting · last heard ${Math.max(1, Math.round(link.hubSilentS / 60))} min ago`
  } else if (!demo && !link.connected) {
    dot = '#b9bdb8'
    text = link.cloudError ?? 'Connecting to Haven Hub…'
  }
  return (
    <div className="flex items-center gap-[10px] pt-2">
      <span className="size-2 shrink-0 rounded-full" style={{ background: dot }} />
      <p className="text-[12.5px] leading-4" style={{ color: PC.secondary }}>
        {text}
      </p>
    </div>
  )
}
