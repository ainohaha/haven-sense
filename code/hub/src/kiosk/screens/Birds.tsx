import { simPower } from '../../sim'
import { api, usePoll, type Bird } from '../api'
import type { Route, ScreenProps } from '../routes'
import { Button, Dot, PageTitle, relDayTime, RoomIcon } from '../ui'
import { BirdAdd } from './birdAdd'
import { BirdDetail } from './birdDetail'
import { C, codeOf, SignalBars, signalWord, STATUS } from './birdParts'
import { demoBirds, type BirdsSource } from './birds.demo'

// Birds: overview 13:693 · bird detail 13:851 / 24:1946 (dialogs 17:1351, 24:1706, 24:1822) ·
// Add a Bird 23:1596, 23:1674, 23:1757.

export function Birds(props: ScreenProps & { route: Route }) {
  const src: BirdsSource = props.demo ? demoBirds : api
  const { route } = props
  if (route.name === 'bird') return <BirdDetail {...props} src={src} room={route.room} />
  if (route.name === 'addBird') return <BirdAdd {...props} src={src} />
  return <Overview {...props} src={src} />
}

export function birdsSubtitle(birds: Bird[]) {
  if (!birds.length) return 'No Canary Birds yet'
  const n = birds.length
  const bad = birds.filter((b) => b.status !== 'online').length
  return `${n} Canary Bird${n === 1 ? '' : 's'} · ${bad ? `${bad} need${bad === 1 ? 's' : ''} attention` : 'all working'}`
}

function Overview({ go, src }: ScreenProps & { src: BirdsSource }) {
  const [data, , failed] = usePoll(src.birds, 5000, [src])
  const birds = data?.birds ?? []
  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col gap-[26px] py-[30px] pr-10 pl-12">
      <div className="flex items-center justify-between">
        <div className="flex flex-col gap-1">
          <PageTitle title="Birds" />
          <p className="text-[15px] leading-5" style={{ color: C.secondary }}>
            {data ? birdsSubtitle(birds) : failed ? 'The hub did not answer' : 'Loading…'}
          </p>
        </div>
        <Button icon="plus" className="w-[120px]" onClick={() => go({ name: 'addBird' })}>
          Add Bird
        </Button>
      </div>

      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex pr-6 pb-[10px] pl-5 text-[11px] leading-[14px] font-semibold tracking-[0.88px] uppercase" style={{ color: C.faint }}>
          <p className="min-w-0 flex-1">Bird</p>
          <p className="w-[150px]">Status</p>
          <p className="w-[130px]">Signal</p>
          <p className="w-[90px]">Battery</p>
          <p className="w-[150px]">Last self-test</p>
          <p className="w-[18px]" />
        </div>
        <div className="-mx-4 -mb-4 flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {birds.map((b) => (
            <BirdRow key={b.room} bird={b} onClick={() => go({ name: 'bird', room: b.room })} />
          ))}
          {data && !birds.length && (
            <p className="pt-2 pl-5 text-[15px] leading-5 text-muted">Add a Canary Bird to start watching a room.</p>
          )}
        </div>
      </div>
    </div>
  )
}

function BirdRow({ bird: b, onClick }: { bird: Bird; onClick: () => void }) {
  const st = STATUS[b.status]
  const off = b.status === 'offline'
  return (
    <button onClick={onClick} className="flex h-[72px] w-full shrink-0 items-center rounded-lg bg-card pr-6 pl-5 text-left shadow-lift">
      <span className="flex min-w-0 flex-1 items-center gap-[14px]">
        <span className={`flex size-8 shrink-0 items-center justify-center ${off ? 'text-[#a3a8a3]' : 'text-ink'}`}>
          <RoomIcon icon={b.icon} size={27.865} />
        </span>
        <span className="flex min-w-0 flex-col gap-[2px] whitespace-nowrap">
          <span className="truncate text-[15.5px] leading-[18px] font-semibold text-ink">{b.name}</span>
          <span className="text-[12.5px] leading-4 text-muted">{codeOf(b)}</span>
        </span>
      </span>
      <span className="flex h-5 w-[150px] items-center gap-2">
        <Dot color={st.dot} />
        <span className="text-[13px] leading-[18px] font-semibold whitespace-nowrap" style={{ color: st.color }}>
          {st.text}
        </span>
      </span>
      <span className="flex h-5 w-[130px] items-center gap-[10px]">
        <SignalBars bars={b.bars} />
        <span className="text-[14px] leading-[18px] whitespace-nowrap" style={{ color: C.secondary }}>
          {signalWord(b.bars)}
        </span>
      </span>
      {/* battery: simulated until the birds report one (src/sim.ts) */}
      <span className="w-[90px] text-[14px] leading-[18px] whitespace-nowrap text-ink">{Math.round(b.battery ?? simPower(b.room).pct)}%</span>
      <span className="w-[150px] text-[14px] leading-[18px] whitespace-nowrap" style={{ color: C.secondary }}>
        {b.last_selftest ? relDayTime(b.last_selftest) : 'Not run yet'}
      </span>
    </button>
  )
}
