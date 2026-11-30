import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CLOUD, cleanCode, installAppLinks, pairCodeFromUrl, pairPhone, sendLoginLink, useMembership, useSession } from '../cloud'
import { useHubConnection } from '../hub'
import { DEMO_METRIC, DEMO_ROOM, DEMO_SCREEN, PHONE_DEMO, phoneDemoLink } from './demo'
import { tabOf, type PhoneProps, type PhoneRoute } from './routes'
import { Bird } from './screens/Bird'
import { Birds } from './screens/Birds'
import { Help } from './screens/Help'
import { HelpOnWay } from './screens/HelpOnWay'
import { History } from './screens/History'
import { Home } from './screens/Home'
import { Leak } from './screens/Leak'
import { Room } from './screens/Room'
import { Sensor } from './screens/Sensor'
import { Settings } from './screens/Settings'
import { BigButton, HomeIndicator, PageTitle, StatusBar, TabPage, type Tab } from './ui'

// The Haven phone app (Figma page "Mobile - iPhone 16"). Cloud build: live data from Supabase
// after signing in. Opened from the hub at home (http://10.42.0.1:5000/?phone): the hub itself,
// no sign-in, and the camera picture works.

function initialRoute(): PhoneRoute {
  const p = new URLSearchParams(window.location.search)
  // a tapped alert opens the app at ?room=<id>
  const room = p.get('room')
  if (!PHONE_DEMO && room) return { name: 'room', room }
  switch (DEMO_SCREEN) {
    case 'room':
      return { name: 'room', room: DEMO_ROOM }
    case 'sensor':
      return { name: 'sensor', room: DEMO_ROOM, metric: DEMO_METRIC }
    case 'sensorFull':
      return { name: 'sensor', room: DEMO_ROOM, metric: DEMO_METRIC, full: true }
    case 'leak1':
      return { name: 'leak', room: DEMO_ROOM, step: 1 }
    case 'leak2':
      return { name: 'leak', room: DEMO_ROOM, step: 2 }
    case 'help':
      return { name: 'help', room: DEMO_ROOM }
    case 'helpOnWay':
      return { name: 'helpOnWay', room: DEMO_ROOM }
    case 'bird':
      return { name: 'bird', room: DEMO_ROOM }
    case 'history':
    case 'birds':
    case 'settings':
      return { name: DEMO_SCREEN }
  }
  return { name: 'home' }
}

const TAB_ROOT: Record<Tab, PhoneRoute> = { home: { name: 'home' }, history: { name: 'history' }, birds: { name: 'birds' }, settings: { name: 'settings' } }

export default function PhoneApp() {
  const cloud = CLOUD && !PHONE_DEMO
  const { session, ready } = useSession()
  // A scanned "Add a phone" QR opens the app with #pair=<code>: redeem it straight away
  const [scanned, setScanned] = useState(() => (cloud ? pairCodeFromUrl() : null))
  const [again, setAgain] = useState(0)
  const member = useMembership(cloud ? session : null, again)
  // Once the code screen is up it stays up while it signs in (the new session re-checks membership)
  const pairing = useRef(false)
  if (cloud) {
    if (!ready || (session && member === null && !scanned && !pairing.current)) return <Shell><div className="h-full" /></Shell>
    if (!session || member !== true || scanned) {
      pairing.current = true
      return <Pair scanned={scanned} onPaired={() => { pairing.current = false; setScanned(null); setAgain((n) => n + 1) }} />
    }
  }
  return <Main />
}

function Main() {
  const live = useHubConnection(!PHONE_DEMO)
  const link = useMemo(() => (PHONE_DEMO ? phoneDemoLink(PHONE_DEMO) : live), [live])
  const [stack, setStack] = useState<PhoneRoute[]>(() => [initialRoute()])
  const route = stack[stack.length - 1]

  useEffect(() => {
    if (!PHONE_DEMO) installAppLinks()
  }, [])

  const go = useCallback((r: PhoneRoute) => {
    setStack((s) => (r.name === 'home' ? [r] : [...s, r]))
    document.querySelector('main')?.scrollTo(0, 0)
  }, [])
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : [{ name: 'home' }])), [])

  // Android back button / swipe: step back inside the app
  useEffect(() => {
    if (PHONE_DEMO) return
    window.history.pushState(null, '')
    const onPop = () => {
      back()
      window.history.pushState(null, '')
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [back])

  const props: PhoneProps = { link, go, back, demo: !!PHONE_DEMO }
  const tab = tabOf(route)
  const onTab = (t: Tab) => setStack([TAB_ROOT[t]])

  // Full-screen flows (no tab bar) draw their own frame
  if (route.name === 'leak') return <Shell><Leak {...props} route={route} /></Shell>
  if (route.name === 'help') return <Shell><Help {...props} route={route} /></Shell>
  if (route.name === 'helpOnWay') return <Shell><HelpOnWay {...props} route={route} /></Shell>
  if (route.name === 'sensor' && route.full) return <Shell><Sensor {...props} route={route} /></Shell>

  let screen
  switch (route.name) {
    case 'room':
      screen = <Room {...props} route={route} />
      break
    case 'sensor':
      screen = <Sensor {...props} route={route} />
      break
    case 'history':
      screen = <History {...props} route={route} />
      break
    case 'birds':
      screen = <Birds {...props} route={route} />
      break
    case 'bird':
      screen = <Bird {...props} route={route} />
      break
    case 'settings':
      screen = <Settings {...props} route={route} />
      break
    default:
      screen = <Home {...props} />
  }
  return (
    <Shell>
      <TabPage tab={tab} onNav={onTab}>
        {!PHONE_DEMO && CLOUD && link.hubSilentS != null && (
          <p className="mx-5 mt-2 rounded-[12px] bg-[#fff3e6] px-4 py-3 text-[13px] leading-[18px] text-attention-text">
            The hub has not reported for {Math.round(link.hubSilentS / 60)} min. Readings may be out of date.
          </p>
        )}
        {screen}
      </TabPage>
    </Shell>
  )
}

/** Phone-width column, full height; the page itself never scrolls (screens scroll inside) */
export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full w-full justify-center bg-bg select-text">
      <div className="relative h-full w-full max-w-[480px] overflow-hidden bg-bg">{children}</div>
    </div>
  )
}

/** No account: the hub's screen shows a one-time code (Settings > Household > Add a phone) */
function Pair({ scanned, onPaired }: { scanned: string | null; onPaired: () => void }) {
  const [code, setCode] = useState(scanned ? `${scanned.slice(0, 4)}-${scanned.slice(4)}` : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState(false)

  const connect = useCallback(async (c: string) => {
    setBusy(true)
    setError(null)
    const err = await pairPhone(c)
    setBusy(false)
    if (err) setError(err)
    else onPaired()
  }, [onPaired])

  const tried = useRef(false) // a scanned code is redeemed once (each code works once)
  useEffect(() => {
    if (scanned && !tried.current) {
      tried.current = true
      void connect(scanned)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (email) return <Login onBack={() => setEmail(false)} />
  return (
    <Shell>
      <div className="flex h-full flex-col">
        <StatusBar />
        <div className="flex flex-1 flex-col gap-6 px-6 pt-16">
          <img src="/haven/logo.svg" alt="Haven" className="h-[41px] w-[66px]" />
          <PageTitle>Connect to your hub</PageTitle>
          <p className="text-[15px] leading-[22px] text-muted">
            On the hub, open Settings, then Household, then Add a phone. Scan the code with this phone’s camera, or type it here.
          </p>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              void connect(code)
            }}
          >
            <label htmlFor="code" className="text-[13px] font-medium text-muted">
              Code from the hub
            </label>
            <input
              id="code"
              required
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              maxLength={9}
              placeholder="ABCD-2345"
              value={code}
              onChange={(e) => {
                const c = cleanCode(e.target.value).slice(0, 8)
                setCode(c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c)
              }}
              className="h-[54px] rounded-[15px] border border-[#e3e1d8] bg-card px-4 font-mono text-[22px] tracking-[3px] text-ink"
            />
            <BigButton className="mt-2" disabled={busy || cleanCode(code).length !== 8}>{busy ? 'Connecting…' : 'Connect'}</BigButton>
            {error && <p className="text-[13px] leading-[18px] text-danger">{error}</p>}
          </form>
          <p className="text-[13px] leading-[18px] text-muted">
            No account needed. Each code works once, for 10 minutes. If you added Haven to your Home Screen, open it from there and type the code, so the app there is the one that connects.
          </p>
          <button type="button" onClick={() => setEmail(true)} className="self-start text-[13px] font-medium text-muted underline">
            Sign in with email instead
          </button>
        </div>
        <HomeIndicator />
      </div>
    </Shell>
  )
}

function Login({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Shell>
      <div className="flex h-full flex-col">
        <StatusBar />
        <div className="flex flex-1 flex-col gap-6 px-6 pt-16">
          <img src="/haven/logo.svg" alt="Haven" className="h-[41px] w-[66px]" />
          <PageTitle>Sign in</PageTitle>
          {sent ? (
            <p className="text-[15px] leading-[22px] text-muted">Check your email for a sign-in link, then open it on this phone.</p>
          ) : (
            <form
              className="flex flex-col gap-3"
              onSubmit={async (e) => {
                e.preventDefault()
                const err = await sendLoginLink(email.trim())
                setError(err)
                setSent(!err)
              }}
            >
              <label htmlFor="email" className="text-[13px] font-medium text-muted">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-[54px] rounded-[15px] border border-[#e3e1d8] bg-card px-4 text-[17px] text-ink"
              />
              <BigButton className="mt-2">Send sign-in link</BigButton>
              {error && <p className="text-[13px] text-danger">{error}</p>}
            </form>
          )}
          <button type="button" onClick={onBack} className="self-start text-[13px] font-medium text-muted underline">
            Use a code from the hub instead
          </button>
        </div>
        <HomeIndicator />
      </div>
    </Shell>
  )
}
