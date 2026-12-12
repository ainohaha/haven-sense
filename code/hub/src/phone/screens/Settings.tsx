import { useEffect, useState } from 'react'
import { CLOUD, enablePush, installAppLinks, isPairedPhone, pushState, removePhone, signOut, useSession, type PushState } from '../../cloud'
import { Toggle } from '../../kiosk/ui'
import { loadContacts, saveContacts, type Contacts } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { BigButton, Caption, PageTitle } from '../ui'
import { useBirds } from './birdsData'
import { DEMO_CONTACTS, DEMO_LOCAL, DEMO_PUSH, DEMO_SETTINGS_SHEET } from './settingsDemo'
import { Field, PC, Sheet, SetRow, useToast } from './settingsUi'

// Settings tab (no Figma frame: built from the phone frames and the hub's Settings rows).
//  THIS PHONE: alerts on this phone (Web Push, cloud build only) and the Home Screen hint
//  EMERGENCY NUMBERS: this phone's own numbers for Get help (data.ts Contacts, kept on the phone)
//  HOME: the hub's state; everything else is changed on the hub screen
//  ACCOUNT: sign out (cloud build only)
// Opened from the hub at home (?phone without the cloud) there is no account and no alerts.

const PUSH_TEXT: Record<PushState, string> = {
  on: 'You get an alert when a room needs attention or you need to get out.',
  off: 'Get an alert on this phone when a room needs attention or you need to get out.',
  blocked: 'Notifications are blocked for Haven. Allow them in the phone’s settings.',
  'needs-install': 'On iPhone, add Haven to the Home Screen first (Share, Add to Home Screen), then open it from there.',
  unsupported: 'This browser can’t show alerts. Open Haven in Safari or Chrome.',
}

type Editor = 'address' | 'gas' | 'electric' | 'contact' | 'technician'

const EDITORS: Record<Editor, { title: string; fields: { key: keyof Contacts; label: string; type?: string; placeholder?: string }[]; note?: string }> = {
  address: { title: 'Home address', fields: [{ key: 'address', label: 'Address', placeholder: '24 Maple Ave' }], note: 'Read out when you call for help, so responders find the house.' },
  gas: {
    title: 'Gas emergency line',
    fields: [{ key: 'gasName', label: 'Gas company', placeholder: 'Riverside Gas & Electric' }, { key: 'gasPhone', label: 'Emergency number', type: 'tel' }],
    note: 'Your gas company’s 24 hour leak line, printed on the gas bill. They can shut off the gas at the street.',
  },
  electric: {
    title: 'Electric emergency line',
    fields: [{ key: 'electricName', label: 'Electric company', placeholder: 'Riverside Gas & Electric' }, { key: 'electricPhone', label: 'Emergency number', type: 'tel' }],
    note: 'They can cut the power safely from outside.',
  },
  contact: {
    title: 'Emergency contact',
    fields: [{ key: 'contactName', label: 'Name', placeholder: 'Alex' }, { key: 'contactPhone', label: 'Phone number', type: 'tel' }],
    note: 'Someone to call when you need help: a family member or a neighbour.',
  },
  technician: { title: 'Haven technician', fields: [{ key: 'technicianPhone', label: 'Phone number', type: 'tel' }], note: 'The number for a certified service visit.' },
}

export function Settings({ link, demo }: PhoneProps & { route: PhoneRoute }) {
  const cloud = demo ? !DEMO_LOCAL : CLOUD
  const { session } = useSession()
  const paired = demo || isPairedPhone(session)   // joined with a code from the hub, no account
  const [contacts, setContacts] = useState<Contacts>(() => (demo ? DEMO_CONTACTS : loadContacts()))
  const [editing, setEditing] = useState<Editor | null>(demo && DEMO_SETTINGS_SHEET && DEMO_SETTINGS_SHEET in EDITORS ? (DEMO_SETTINGS_SHEET as Editor) : null)
  const [toast, say] = useToast()
  const { birds } = useBirds(link, demo)

  const update = (c: Contacts) => {
    setContacts(c)
    if (!demo) saveContacts(c)
  }
  const line = (...parts: string[]) => parts.filter(Boolean).join(' · ')

  const hub =
    demo || (link.connected && link.hubSilentS == null) ? { text: 'Online', color: PC.clearText }
    : link.hubSilentS != null ? { text: `Not reporting for ${Math.max(1, Math.round(link.hubSilentS / 60))} min`, color: PC.elevatedText }
    : { text: link.cloudError ?? 'Connecting…', color: 'var(--color-muted)' }

  return (
    <div className="flex flex-col gap-7 px-5 pt-2 pb-8">
      <PageTitle>Settings</PageTitle>

      <section className="flex flex-col">
        <Caption className="pb-1">This phone</Caption>
        {cloud ? (
          <PhoneAlerts home={link.home} demo={demo} say={say} />
        ) : (
          <SetRow title="Alerts" detail="Phone alerts need the Haven app from the cloud. Opened from the hub at home, this page shows your home but can’t alert you." />
        )}
      </section>

      <section className="flex flex-col">
        <Caption>Emergency numbers</Caption>
        <p className="pt-2 pb-1 text-[12.5px] leading-4 text-muted">Get help calls these. They stay on this phone and aren’t sent to Haven or the hub.</p>
        <SetRow title="Home address" detail={contacts.address || 'For responders'} value={contacts.address ? undefined : 'Add'} onClick={() => setEditing('address')} />
        <SetRow title="Gas emergency line" detail={line(contacts.gasName, contacts.gasPhone) || 'Shuts off gas at the street'} value={contacts.gasPhone ? undefined : 'Add'} onClick={() => setEditing('gas')} />
        <SetRow title="Electric emergency line" detail={line(contacts.electricName, contacts.electricPhone) || 'Cuts power safely'} value={contacts.electricPhone ? undefined : 'Add'} onClick={() => setEditing('electric')} />
        <SetRow title="Emergency contact" detail={line(contacts.contactName, contacts.contactPhone) || 'A family member or neighbour'} value={contacts.contactPhone ? undefined : 'Add'} onClick={() => setEditing('contact')} />
        <SetRow title="Haven technician" detail={contacts.technicianPhone || 'Certified service visit'} value={contacts.technicianPhone ? undefined : 'Add'} onClick={() => setEditing('technician')} />
        <SetRow
          title="Share live readings with responders"
          detail="They see the bird’s readings and the spot you marked"
          right={<Toggle label="Share live readings with responders" on={contacts.shareReadings} onChange={(v) => update({ ...contacts, shareReadings: v })} />}
        />
      </section>

      <section className="flex flex-col">
        <Caption className="pb-1">Home</Caption>
        <SetRow
          title="Haven Hub"
          detail={birds.length ? `${birds.length} Canary bird${birds.length === 1 ? '' : 's'}` : 'No birds yet'}
          right={
            <span className="flex shrink-0 items-center gap-2 text-[13.5px] leading-[18px] font-medium" style={{ color: hub.color }}>
              <span className="size-2 rounded-full" style={{ background: hub.color }} />
              {hub.text}
            </span>
          }
        />
        <SetRow title="Hub settings" detail="Change hub settings on the hub screen: alerts, display, sharing, Wi-Fi, rooms and birds." />
      </section>

      {cloud && (
        <section className="flex flex-col">
          <Caption className="pb-1">{paired ? 'This phone' : 'Account'}</Caption>
          {paired ? (
            <SetRow
              title="Remove this phone"
              detail="It stops getting alerts and readings. To connect it again, show a new code on the hub."
              onClick={demo ? () => say('Phone removed (demo)') : () => { if (window.confirm('Remove this phone from your home?')) void removePhone().then(() => window.location.reload()) }}
            />
          ) : (
            <SetRow title="Sign out" detail="Alerts stop on this phone until you sign in again" onClick={demo ? () => say('Signed out (demo)') : () => void signOut()} />
          )}
        </section>
      )}

      {editing && (
        <EditSheet
          editor={editing}
          contacts={contacts}
          onClose={() => setEditing(null)}
          onSave={(c) => {
            update(c)
            setEditing(null)
            say('Saved on this phone')
          }}
        />
      )}
      {toast}
    </div>
  )
}

function PhoneAlerts({ home, demo, say }: { home: string | null; demo: boolean; say: (t: string, ok?: boolean) => void }) {
  const [push, setPush] = useState<PushState>(demo ? (DEMO_PUSH as PushState) : 'off')
  const [busy, setBusy] = useState(false)
  const standalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
  useEffect(() => {
    if (demo) return
    installAppLinks() // manifest and icons, so the phone offers to install the app
    pushState().then(setPush).catch(() => setPush('unsupported'))
  }, [demo])

  const turnOn = async () => {
    setBusy(true)
    const err = demo ? null : await enablePush(home)
    setBusy(false)
    if (demo) setPush('on')
    else setPush(await pushState().catch(() => 'unsupported' as PushState))
    say(err ?? 'Alerts are on for this phone', !err)
  }

  return (
    <>
      <SetRow
        title="Alerts on this phone"
        detail={PUSH_TEXT[push]}
        right={
          push === 'off' ? (
            <button onClick={turnOn} disabled={busy} className="h-11 shrink-0 rounded-[12px] bg-card px-4 text-[14px] leading-[18px] font-semibold text-ink shadow-lift disabled:opacity-40">
              {busy ? 'Turning on…' : 'Turn on'}
            </button>
          ) : push === 'on' ? (
            <span className="shrink-0 text-[13.5px] font-semibold" style={{ color: PC.clearText }}>On</span>
          ) : push === 'blocked' ? (
            <span className="shrink-0 text-[13.5px] font-semibold" style={{ color: PC.elevatedText }}>Blocked</span>
          ) : undefined
        }
      />
      {!standalone && push !== 'needs-install' && (
        <SetRow title="Install the app" detail="Add Haven to the Home Screen so it opens like an app: in the browser menu, Add to Home Screen or Install." />
      )}
    </>
  )
}

function EditSheet({ editor, contacts, onClose, onSave }: { editor: Editor; contacts: Contacts; onClose: () => void; onSave: (c: Contacts) => void }) {
  const e = EDITORS[editor]
  const [draft, setDraft] = useState<Contacts>(contacts)
  return (
    <Sheet title={e.title} onClose={onClose}>
      <form
        className="flex flex-col gap-4 pb-1"
        onSubmit={(ev) => {
          ev.preventDefault()
          const clean = { ...draft }
          for (const f of e.fields) (clean[f.key] as string) = String(draft[f.key]).trim()
          onSave(clean)
        }}
      >
        {e.fields.map((f, i) => (
          <Field
            key={f.key}
            id={`contact-${f.key}`}
            label={f.label}
            type={f.type}
            placeholder={f.placeholder}
            autoFocus={i === 0}
            autoComplete="off"
            value={String(draft[f.key])}
            onChange={(v) => setDraft({ ...draft, [f.key]: v })}
          />
        ))}
        {e.note && <p className="text-[13px] leading-[18px] text-muted">{e.note}</p>}
        <BigButton className="w-full">Save</BigButton>
      </form>
    </Sheet>
  )
}
