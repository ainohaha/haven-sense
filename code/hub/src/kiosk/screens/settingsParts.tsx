import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TextField } from '../Keyboard'
import { Button, Dialog, Icon, Slider, Toggle } from '../ui'

// Building blocks of the Settings panes (Figma "Setting row" 14:978, "Settings category" 14:989).

const SECONDARY = 'text-[#66775f]' // text/secondary

/** Pane heading, e.g. "Alerts" */
export function PaneTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-[18px] leading-6 font-semibold whitespace-nowrap text-ink">{children}</h2>
}

/** Small caps group label above a set of rows ("ALARM", "QUIET HOURS") */
export function Group({ children }: { children: ReactNode }) {
  return <p className="pt-[18px] pb-[2px] text-[11px] leading-[14px] font-semibold tracking-[0.88px] whitespace-nowrap text-[#a3a8a2] uppercase">{children}</p>
}

/** Value text with a chevron ("2 devices >"); no chevron when the row does nothing */
export function Value({ text, chevron = true }: { text: ReactNode; chevron?: boolean }) {
  return (
    <span className={`flex shrink-0 items-center gap-[6px] text-[14px] leading-[18px] whitespace-nowrap ${SECONDARY}`}>
      {text}
      {chevron && <Icon name="settings-chevron" size={18} className="text-[#b9bdb6]" />}
    </span>
  )
}

/**
 * Title + description on the left, a control on the right, divider below.
 * onClick makes the whole row a button (value + chevron rows).
 */
export function Row({
  title, description, control, onClick, last, tone, label,
}: {
  title: ReactNode
  description?: ReactNode
  control?: ReactNode
  onClick?: () => void
  last?: boolean
  tone?: 'danger'
  label?: string
}) {
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px] text-left">
        <span className={`text-[14.5px] leading-[18px] font-medium whitespace-nowrap ${tone === 'danger' ? 'text-danger' : 'text-ink'}`}>{title}</span>
        {description != null && <span className="text-[12.5px] leading-4 text-muted">{description}</span>}
      </span>
      {control}
    </>
  )
  const cls = `flex w-full items-center gap-6 py-[11px] ${last ? '' : 'border-b border-[#e9e7e0]'}`
  if (onClick)
    return (
      <button onClick={onClick} aria-label={label} className={`${cls} min-h-[59px]`}>
        {body}
      </button>
    )
  return <div className={`${cls} min-h-[59px]`}>{body}</div>
}

export function ToggleRow({ title, description, on, onChange, last }: { title: string; description?: ReactNode; on: boolean; onChange: (v: boolean) => void; last?: boolean }) {
  // The whole row toggles (the switch alone is smaller than a 40 px target)
  return (
    <div onClick={() => onChange(!on)} className="w-full cursor-pointer">
      <Row
        title={title}
        description={description}
        last={last}
        control={
          <span onClick={(e) => e.stopPropagation()} className="-my-[2px] flex h-10 shrink-0 items-center">
            <Toggle on={on} onChange={onChange} label={title} />
          </span>
        }
      />
    </div>
  )
}

/** Slider with a % value; holds the value locally and saves a moment after the finger stops */
export function SliderRow({ title, description, value, onSave, min = 0, max = 100 }: { title: string; description?: ReactNode; value: number; onSave: (v: number) => void; min?: number; max?: number }) {
  const [v, setV] = useState(value)
  const timer = useRef<number | undefined>(undefined)
  const dragging = useRef(false)
  useEffect(() => {
    if (!dragging.current) setV(value)
  }, [value])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const change = (n: number) => {
    setV(n)
    dragging.current = true
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      dragging.current = false
      onSave(n)
    }, 350)
  }
  return (
    <Row
      title={title}
      description={description}
      control={
        <span className="flex shrink-0 items-center gap-[14px]">
          <Slider value={v} onChange={change} min={min} max={max} label={title} className="w-[220px]" />
          <span className={`w-9 text-right text-[14px] leading-[18px] ${SECONDARY}`}>{v}%</span>
        </span>
      }
    />
  )
}

// ---------------------------------------------------------------- dialogs

export function DialogText({ title, children, tone }: { title: ReactNode; children?: ReactNode; tone?: 'danger' }) {
  return (
    <div className="flex flex-col gap-2 px-6 pt-6 pb-2">
      <p className={`text-[19px] leading-6 font-semibold ${tone === 'danger' ? 'text-danger' : 'text-heading'}`}>{title}</p>
      {children != null && <div className="flex flex-col gap-2 text-[13.5px] leading-[19px] text-muted">{children}</div>}
    </div>
  )
}

export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="flex justify-end gap-2 px-4 pt-3 pb-4">{children}</div>
}

/** A plain message with an OK button */
export function InfoDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <Dialog onClose={onClose} width={460}>
      <DialogText title={title}>{children}</DialogText>
      <DialogActions>
        <Button onClick={onClose}>OK</Button>
      </DialogActions>
    </Dialog>
  )
}

/** Pick one of a few options (screen timeout) */
export function ChoiceDialog<T extends string | number>({
  title, options, value, onPick, onClose,
}: {
  title: string
  options: { value: T; label: string }[]
  value: T
  onPick: (v: T) => void
  onClose: () => void
}) {
  return (
    <Dialog onClose={onClose} width={360}>
      <DialogText title={title} />
      <div className="flex flex-col gap-[2px] px-3 pt-2">
        {options.map((o) => {
          const on = o.value === value
          return (
            <button
              key={String(o.value)}
              role="radio"
              aria-checked={on}
              onClick={() => {
                onPick(o.value)
                onClose()
              }}
              className={`flex h-11 items-center justify-between rounded-[10px] px-3 text-left text-[14.5px] leading-[18px] text-ink ${on ? 'bg-[#f1f2ee] font-semibold' : ''}`}
            >
              {o.label}
              {on && <Icon name="check" size={16} />}
            </button>
          )
        })}
      </div>
      <DialogActions>
        <Button variant="ghost" tone="muted" onClick={onClose}>
          Cancel
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/** "Are you sure" with a primary action */
export function ConfirmDialog({
  title, children, action, onAction, onClose, tone, busy,
}: {
  title: string
  children: ReactNode
  action: string
  onAction: () => void
  onClose: () => void
  tone?: 'danger'
  busy?: boolean
}) {
  return (
    <Dialog onClose={onClose} width={440}>
      <DialogText title={title}>{children}</DialogText>
      <DialogActions>
        <Button variant="ghost" tone="muted" onClick={onClose}>
          Cancel
        </Button>
        <Button tone={tone} onClick={onAction} disabled={busy}>
          {action}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/** Edit one line of text with the on-screen keyboard (docked at the bottom, so the dialog sits high) */
export function TextDialog({
  title, note, label, value, placeholder, onSave, onClose, allowEmpty = true,
}: {
  title: string
  note?: ReactNode
  label: string
  value: string
  placeholder?: string
  onSave: (v: string) => void
  onClose: () => void
  allowEmpty?: boolean
}) {
  const [v, setV] = useState(value)
  const save = () => {
    onSave(v.trim())
    onClose()
  }
  return (
    <Dialog width={520} className="-translate-y-[150px]">
      <DialogText title={title}>{note}</DialogText>
      <div className="px-6 pt-3">
        <TextField label={label} value={v} onChange={setV} placeholder={placeholder} autoFocus onDone={save} />
      </div>
      <DialogActions>
        <Button variant="ghost" tone="muted" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} disabled={!allowEmpty && !v.trim()}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  )
}

// ---------------------------------------------------------------- time picker

/** "20:00" -> "8:00 PM" */
export function clock12(hhmm: string) {
  const [h, m] = parseHM(hhmm)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

function parseHM(hhmm: string): [number, number] {
  const [h, m] = (hhmm || '0:0').split(':').map((x) => Number(x) || 0)
  return [Math.min(23, Math.max(0, h)), Math.min(59, Math.max(0, m))]
}

const hm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`

function Stepper({ value, onUp, onDown, label }: { value: string; onUp: () => void; onDown: () => void; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <button aria-label={`${label} up`} onClick={onUp} className="flex h-10 w-14 items-center justify-center rounded-sm bg-card text-ink shadow-lift">
        <Icon name="chevron-up" size={18} />
      </button>
      <span className="w-14 text-center text-[30px] leading-[40px] font-semibold text-heading tabular-nums">{value}</span>
      <button aria-label={`${label} down`} onClick={onDown} className="flex h-10 w-14 items-center justify-center rounded-sm bg-card text-ink shadow-lift">
        <Icon name="chevron-down" size={18} />
      </button>
    </div>
  )
}

function TimeSetter({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [h, m] = parseHM(value)
  const pm = h >= 12
  const h12 = h % 12 || 12
  const setH12 = (n: number) => onChange(hm((((n - 1 + 12) % 12) + 1) % 12 + (pm ? 12 : 0), m))
  const setM = (n: number) => onChange(hm(h, (n + 60) % 60))
  return (
    <div className="flex flex-col items-center gap-3">
      <p className="text-[11px] leading-[14px] font-semibold tracking-[0.88px] text-[#a3a8a2] uppercase">{label}</p>
      <div className="flex items-center gap-2">
        <Stepper label={`${label} hour`} value={String(h12)} onUp={() => setH12(h12 + 1)} onDown={() => setH12(h12 - 1)} />
        <span className="pb-[2px] text-[30px] leading-[40px] font-semibold text-heading">:</span>
        <Stepper label={`${label} minutes`} value={String(m).padStart(2, '0')} onUp={() => setM(m - (m % 15) + 15)} onDown={() => setM(m % 15 ? m - (m % 15) : m - 15)} />
        <div className="ml-2 flex flex-col gap-[6px]">
          {(['AM', 'PM'] as const).map((p) => {
            const on = (p === 'PM') === pm
            return (
              <button
                key={p}
                aria-pressed={on}
                onClick={() => onChange(hm((h % 12) + (p === 'PM' ? 12 : 0), m))}
                className={`h-10 w-[52px] rounded-sm text-[13.5px] leading-[18px] font-semibold ${on ? 'bg-card text-ink shadow-lift' : 'text-muted'}`}
              >
                {p}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** Quiet hours start and end, in 15 minute steps */
export function QuietHoursDialog({ start, end, onSave, onClose }: { start: string; end: string; onSave: (start: string, end: string) => void; onClose: () => void }) {
  const [s, setS] = useState(start)
  const [e, setE] = useState(end)
  return (
    <Dialog onClose={onClose} width={560}>
      <DialogText title="Quiet hours">
        <p>Elevated alerts wait until quiet hours end. Danger alarms always sound.</p>
      </DialogText>
      <div className="flex items-start justify-center gap-10 px-6 pt-4 pb-2">
        <TimeSetter label="Starts" value={s} onChange={setS} />
        <TimeSetter label="Ends" value={e} onChange={setE} />
      </div>
      <DialogActions>
        <Button variant="ghost" tone="muted" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={s === e}
          onClick={() => {
            onSave(s, e)
            onClose()
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  )
}
