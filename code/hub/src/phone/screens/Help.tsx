import { useState, type ReactNode } from 'react'
import { Icon, Toggle } from '../../kiosk/ui'
import type { Contacts, HelpStep } from '../data'
import { loadHelp, tel } from '../data'
import type { PhoneProps, PhoneRoute } from '../routes'
import { HomeIndicator, IconButton, StatusBar } from '../ui'
import { flowRoom, recordCall, useContacts } from './helpData'

// Get help 31:2899. Every row dials for real (tel:), after noting the call for Help on the way
// and telling the hub once so the household's other phones get a push. Numbers, names and the
// address are this phone's Contacts (Settings edits the same); 911 is always there.

type Field = { key: keyof Contacts; label: string; type: 'tel' | 'text'; placeholder: string }

const FORMS: Record<string, Field[]> = {
  gas: [
    { key: 'gasName', label: 'Company (optional)', type: 'text', placeholder: 'Your gas company' },
    { key: 'gasPhone', label: 'Gas emergency number', type: 'tel', placeholder: 'Phone number' },
  ],
  electric: [
    { key: 'electricName', label: 'Company (optional)', type: 'text', placeholder: 'Your electric company' },
    { key: 'electricPhone', label: 'Electric emergency number', type: 'tel', placeholder: 'Phone number' },
  ],
  contact: [
    { key: 'contactName', label: 'Name', type: 'text', placeholder: 'A neighbour, friend or family member' },
    { key: 'contactPhone', label: 'Phone number', type: 'tel', placeholder: 'Phone number' },
  ],
  technician: [{ key: 'technicianPhone', label: 'Technician’s number', type: 'tel', placeholder: 'Phone number' }],
  address: [{ key: 'address', label: 'Home address', type: 'text', placeholder: 'Street and number' }],
}

export function Help({ link, go, back, demo, route }: PhoneProps & { route: PhoneRoute }) {
  const r = flowRoom(link, route.name === 'help' ? route.room : null)
  const roomId = r?.id ?? null
  const [c, update] = useContacts(demo)
  const [editing, setEditing] = useState<string | null>(null)

  // Sharing live readings with responders is simulated: with the toggle on, the first call of an
  // emergency (or turning it on during one) logs "Live readings shared" for Help on the way.
  const shareOnce = (on: boolean) => {
    if (demo || !on) return
    const h = loadHelp()
    if (h.steps.length && !h.steps.some((s) => s.kind === 'shared')) recordCall(link, roomId, 'shared', demo)
  }
  const call = (kind: HelpStep['kind']) => () => {
    recordCall(link, roomId, kind, demo)
    shareOnce(c.shareReadings)
    if (kind === 'called_911') window.setTimeout(() => go({ name: 'helpOnWay', room: roomId }), 400)
  }
  const form = (key: string) =>
    editing === key ? (
      <EditForm
        fields={FORMS[key]}
        values={c}
        onCancel={() => setEditing(null)}
        onSave={(patch) => {
          update(patch)
          setEditing(null)
        }}
      />
    ) : null
  const addBtn = (key: string) => ({ onAdd: () => setEditing(editing === key ? null : key) })


  return (
    <div className="flex h-full flex-col">
      <StatusBar />
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div className="flex flex-col gap-[10px] px-5 pt-2 pb-3">
          <div className="flex items-center justify-between">
            <h1 className="font-title text-[24px] leading-[28px] font-bold text-ink">Get help</h1>
            <IconButton icon="x" label="Close" onClick={back} />
          </div>

          <Section>Emergency services</Section>
          <Row
            urgent
            icon="phelp-alert"
            title="Fire department · 911"
            detail={c.address ? `Send a fire truck to ${c.address}` : 'Send a fire truck to your home'}
            number="911"
            onCall={call('called_911')}
          />
          <Row
            urgent
            icon="phelp-flame"
            title="Gas emergency line"
            detail={c.gasName ? `${c.gasName} · shuts off gas at the street` : 'Shuts off gas at the street'}
            number={c.gasPhone}
            onCall={call('called_gas')}
            {...addBtn('gas')}
          >
            {form('gas')}
          </Row>
          <Row
            icon="phelp-bolt"
            title="Electric emergency line"
            detail={c.electricName ? `${c.electricName} · cut power safely` : 'Cut power safely'}
            number={c.electricPhone}
            onCall={call('called_electric')}
            {...addBtn('electric')}
          >
            {form('electric')}
          </Row>

          <Section>People</Section>
          <Row
            icon="phelp-user"
            title={c.contactName ? `${c.contactName} · emergency contact` : 'Emergency contact'}
            detail={demo ? 'Calls Alex and shares your live readings' : c.contactName ? `Calls ${c.contactName}` : 'A neighbour, friend or family member'}
            number={c.contactPhone}
            onCall={call('called_contact')}
            {...addBtn('contact')}
          >
            {form('contact')}
          </Row>
          <Row
            icon="phelp-wrench"
            title="Haven technician"
            detail={demo ? 'Certified service visit · usually within 2 hours' : 'Book a visit to find and fix the leak'}
            number={c.technicianPhone}
            onCall={call('called_technician')}
            {...addBtn('technician')}
          >
            {form('technician')}
          </Row>

          <div className="flex items-center gap-6 border-b border-line py-[11px]">
            <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <p className="text-[14.5px] leading-[18px] font-medium text-ink">Share live readings with responders</p>
              <p className="text-[12.5px] leading-4 text-muted">They see the bird’s readings and the spot you marked</p>
            </div>
            <Toggle
              label="Share live readings with responders"
              on={c.shareReadings}
              onChange={(v) => {
                update({ shareReadings: v })
                shareOnce(v)
              }}
            />
          </div>

          {!c.address && (
            <div>
              <button onClick={() => setEditing(editing === 'address' ? null : 'address')} className="min-h-11 text-[14px] leading-[18px] font-semibold text-muted underline">
                Add your home address
              </button>
              {form('address')}
            </div>
          )}
        </div>
      </div>
      {/* the design draws no home indicator here */}
      {!demo && <HomeIndicator />}
    </div>
  )
}

function Section({ children }: { children: ReactNode }) {
  return <p className="pt-2 text-[11px] leading-[14px] font-semibold tracking-[0.88px] text-faint uppercase">{children}</p>
}

/** Figma "Help option": icon circle, title and detail, round call button (or Add number) */
function Row({ icon, title, detail, number, urgent = false, onCall, onAdd, children }: {
  icon: string
  title: string
  detail: string
  number: string
  urgent?: boolean
  onCall: () => void
  onAdd?: () => void
  children?: ReactNode
}) {
  const tone = urgent ? 'bg-[#fcebdc] text-danger' : 'bg-sidebar text-ink'
  const body = (
    <>
      <span className={`flex size-11 shrink-0 items-center justify-center rounded-[22px] ${tone}`}>
        <Icon name={icon} size={22} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className="text-[16px] leading-[18px] font-medium text-ink">{title}</span>
        <span className="text-[12.5px] leading-4 text-muted">{detail}</span>
      </span>
    </>
  )
  return (
    <div className="border-b border-line">
      <div className="flex items-center gap-[14px] py-[14px]">
        {number ? (
          <a href={tel(number)} onClick={onCall} className="flex min-w-0 flex-1 items-center gap-[14px]">
            {body}
          </a>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-[14px]">{body}</div>
        )}
        {number ? (
          <a href={tel(number)} onClick={onCall} aria-label={`Call ${title}`} className="-m-[2px] flex size-11 shrink-0 items-center justify-center">
            <span className={`flex size-10 items-center justify-center rounded-full ${tone}`}>
              <Icon name="phelp-phone" size={18} />
            </span>
          </a>
        ) : (
          <button onClick={onAdd} className="flex min-h-11 shrink-0 items-center">
            <span className="rounded-full bg-sidebar px-3 py-[9px] text-[12.5px] leading-4 font-semibold whitespace-nowrap text-ink">Add number</span>
          </button>
        )}
      </div>
      {children}
    </div>
  )
}

function EditForm({ fields, values, onSave, onCancel }: { fields: Field[]; values: Contacts; onSave: (patch: Partial<Contacts>) => void; onCancel: () => void }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, String(values[f.key] ?? '')])))
  const required = fields[fields.length - 1].key
  return (
    <form
      className="flex flex-col gap-3 pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(Object.fromEntries(fields.map((f) => [f.key, v[f.key].trim()])) as Partial<Contacts>)
      }}
    >
      {fields.map((f, i) => (
        <label key={f.key} className="flex flex-col gap-1">
          <span className="text-[12.5px] leading-4 font-medium text-muted">{f.label}</span>
          <input
            type={f.type}
            inputMode={f.type === 'tel' ? 'tel' : undefined}
            autoComplete={f.type === 'tel' ? 'tel' : f.key === 'address' ? 'street-address' : 'off'}
            autoFocus={i === 0}
            required={f.key === required}
            placeholder={f.placeholder}
            value={v[f.key]}
            onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
            className="h-12 rounded-[12px] border border-[#e3e1d8] bg-card px-4 text-[16px] text-ink"
          />
        </label>
      ))}
      <div className="flex gap-[10px]">
        <button type="button" onClick={onCancel} className="h-11 flex-1 rounded-[12px] text-[15px] font-semibold text-muted">
          Cancel
        </button>
        <button type="submit" className="h-11 flex-1 rounded-[12px] bg-card text-[15px] font-semibold text-ink shadow-lift">
          Save
        </button>
      </div>
    </form>
  )
}
