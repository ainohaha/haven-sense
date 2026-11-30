import { useEffect, useState } from 'react'
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'

// The phone app: the same screens, fed from Supabase instead of the hub, so it works anywhere.
// Built with (see code/cloud/README.md):
//   VITE_SUPABASE_URL=https://<project>.supabase.co
//   VITE_SUPABASE_ANON_KEY=<anon key>          (public by design: access is limited by the database rules)
//   VITE_VAPID_PUBLIC_KEY=<public VAPID key>   (for phone alerts)
// Without VITE_SUPABASE_URL (the Pi's kiosk build) none of this runs.

const URL = import.meta.env.VITE_SUPABASE_URL as string | undefined
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
const VAPID = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined

export const CLOUD = !!(URL && ANON)
export const supabase: SupabaseClient | null = CLOUD ? createClient(URL!, ANON!) : null

// The hub reports every 2 s; this long without a report = the hub (or its internet) is down
export const HUB_SILENT_S = 20

export function useSession() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(!CLOUD)
  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])
  return { session, ready }
}

export async function sendLoginLink(email: string): Promise<string | null> {
  if (!supabase) return 'Not set up for the cloud'
  const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } })
  return error ? error.message : null
}

export async function signOut() {
  await supabase?.auth.signOut()
}

// ---- pairing this phone with a home, no account (schema.sql: haven_pair) ----
// The hub's screen (Settings > Household > Add a phone) shows a one-time code, also as a QR that
// opens <app>/#pair=<code>. The phone signs in anonymously (a hidden identity, kept on this
// phone) and redeems the code; the database then lets it read that home and send it commands.

/** "abcd-2345" -> "ABCD2345": letters and digits only, as the database compares them */
export const cleanCode = (code: string) => code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()

/** The code from a scanned QR (#pair=...), removed from the address so it is not reused or shared */
export function pairCodeFromUrl(): string | null {
  const m = window.location.hash.match(/pair=([A-Za-z0-9-]+)/)
  if (!m) return null
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
  return cleanCode(m[1])
}

export async function pairPhone(code: string): Promise<string | null> {
  if (!supabase) return 'Not set up for the cloud'
  const c = cleanCode(code)
  if (c.length !== 8) return 'The code has 8 letters and numbers, like ABCD-2345.'
  const { data } = await supabase.auth.getSession()
  if (!data.session) {
    const r = await supabase.auth.signInAnonymously()
    if (r.error) {
      return /anonymous/i.test(r.error.message)
        ? 'Pairing is not switched on yet: in Supabase, allow anonymous sign-ins (Authentication settings).'
        : r.error.message
    }
  }
  const { error } = await supabase.rpc('haven_pair', { code: c })
  return error ? error.message : null
}

/** Is the signed-in phone part of a home yet? null while checking. `again` re-checks (after pairing). */
export function useMembership(session: Session | null, again = 0): boolean | null {
  const [member, setMember] = useState<boolean | null>(null)
  useEffect(() => {
    if (!supabase || !session) return setMember(null)
    let stop = false
    setMember(null)
    supabase.from('home_members').select('home_id').limit(1).then(({ data, error }) => {
      if (!stop) setMember(!error && !!data?.length)
    })
    return () => {
      stop = true
    }
  }, [session, again])
  return member
}

export const isPairedPhone = (session: Session | null) => !!session?.user?.is_anonymous

/** Remove this phone: leave the home, stop its alerts, forget the hidden identity */
export async function removePhone(): Promise<void> {
  if (!supabase) return
  const { data } = await supabase.auth.getUser()
  const me = data.user?.id
  if (me) {
    await supabase.from('push_subscriptions').delete().eq('user_id', me)
    await supabase.from('home_members').delete().eq('user_id', me)
  }
  await supabase.auth.signOut()
}

// ---- the home's live data ----
export type CloudRows = {
  home: string | null
  overall: unknown | null
  rooms: unknown[]
  devices: Record<string, unknown>
  updatedAt: number // hub's last report, seconds
}

export function useCloudData(session: Session | null) {
  const [rows, setRows] = useState<CloudRows>({ home: null, overall: null, rooms: [], devices: {}, updatedAt: 0 })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!supabase || !session) return
    const db = supabase
    let stop = false
    let home: string | null = null
    const rooms = new Map<string, unknown>()

    const load = async () => {
      if (!home) {
        const m = await db.from('home_members').select('home_id').limit(1)
        if (m.error) return setError(m.error.message)
        home = m.data?.[0]?.home_id ?? null
        if (!home) return setError('This account is not a member of a Haven home yet.')
      }
      const [rs, hs] = await Promise.all([
        db.from('room_state').select('room_id, state').eq('home_id', home),
        db.from('hub_state').select('overall, devices, updated_at').eq('home_id', home).maybeSingle(),
      ])
      if (rs.error || hs.error) return setError((rs.error ?? hs.error)!.message)
      rs.data?.forEach((r) => rooms.set(r.room_id, r.state))
      if (!stop) {
        setError(null)
        setRows({
          home, rooms: [...rooms.values()], overall: hs.data?.overall ?? null,
          devices: (hs.data?.devices as Record<string, unknown>) ?? {},
          updatedAt: hs.data ? Date.parse(hs.data.updated_at) / 1000 : 0,
        })
      }
    }

    // Live updates, plus a slow reload in case the live channel drops
    let channel: ReturnType<typeof db.channel> | null = null
    load().then(() => {
      if (stop || !home) return
      channel = db.channel(`haven-${home}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'room_state', filter: `home_id=eq.${home}` },
          (p) => {
            const r = p.new as { room_id: string; state: unknown }
            rooms.set(r.room_id, r.state)
            setRows((prev) => ({ ...prev, rooms: [...rooms.values()] }))
          })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'hub_state', filter: `home_id=eq.${home}` },
          (p) => {
            const h = p.new as { overall: unknown; devices: Record<string, unknown>; updated_at: string }
            setRows((prev) => ({ ...prev, overall: h.overall, devices: h.devices, updatedAt: Date.parse(h.updated_at) / 1000 }))
          })
        .subscribe()
    })
    const timer = window.setInterval(load, 15000)
    return () => {
      stop = true
      window.clearInterval(timer)
      if (channel) db.removeChannel(channel)
    }
  }, [session])

  return { rows, error }
}

// ---- commands to the hub (it picks them up within ~2 s; refused if older than 2 min) ----
export async function sendCommand(home: string | null, kind: 'hush' | 'unhush' | 'privacy' | 'reref' | 'selftest' | 'rename' | 'emergency', target: string,
  args: Record<string, unknown> = {}): Promise<string | null> {
  if (!supabase || !home) return 'Not connected'
  const { error } = await supabase.from('commands').insert({ home_id: home, kind, target, args })
  return error ? error.message : null
}

// ---- phone alerts (Web Push) ----
export type PushState = 'unsupported' | 'needs-install' | 'off' | 'on' | 'blocked'

export function pushSupported(): PushState {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    // iPhone: only a Home Screen app (iOS 16.4+) can get alerts
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    return ios ? 'needs-install' : 'unsupported'
  }
  if (Notification.permission === 'denied') return 'blocked'
  return 'off'
}

export async function pushState(): Promise<PushState> {
  const base = pushSupported()
  if (base !== 'off') return base
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  return sub && Notification.permission === 'granted' ? 'on' : 'off'
}

function urlB64(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export async function enablePush(home: string | null): Promise<string | null> {
  if (!supabase || !home) return 'Not connected'
  if (!VAPID) return 'This app was built without VITE_VAPID_PUBLIC_KEY'
  if (pushSupported() !== 'off') return 'Alerts are not available in this browser'
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return 'Notifications were not allowed'
  const reg = await navigator.serviceWorker.register('/sw.js')
  await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(VAPID) }))
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } }
  const { error } = await supabase.from('push_subscriptions')
    .upsert({ home_id: home, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' })
  return error ? error.message : null
}

// Installable app: manifest + icons (also add these two lines to index.html's <head> so iOS
// picks them up reliably: <link rel="manifest" href="/manifest.webmanifest"> and
// <link rel="apple-touch-icon" href="/icons/icon-192.png">)
export function installAppLinks() {
  const add = (rel: string, href: string) => {
    if (document.querySelector(`link[rel="${rel}"]`)) return
    const l = document.createElement('link')
    l.rel = rel
    l.href = href
    document.head.appendChild(l)
  }
  add('manifest', '/manifest.webmanifest')
  add('apple-touch-icon', '/icons/icon-192.png')
  if (!document.querySelector('meta[name="theme-color"]')) {
    const m = document.createElement('meta')
    m.name = 'theme-color'
    m.content = '#2c352e'
    document.head.appendChild(m)
  }
  if (CLOUD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
}
