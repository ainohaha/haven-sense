import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../../kiosk/ui'

// Pieces shared by the History, Birds, Bird and Settings tabs of the phone app: bottom sheet,
// time range dropdown, short confirmation, settings rows. Same look as the Figma phone frames.

/** Design colours that have no project token yet */
export const PC = {
  secondary: '#66775f', // text/secondary
  clearText: '#3e9b65', // status/clear-text
  elevatedText: '#c0620f', // status/elevated-text
  divider: '#e9e7e0', // line/divider
  hairline: '#e3e1d8', // line/hairline
}

/** Drop shadow of the Dropdown field (55:2995) */
const FIELD_SHADOW = 'drop-shadow-[0_1px_1px_#26302a0d] drop-shadow-[0_6px_9px_#26302a0f]'

/**
 * Bottom sheet over the phone column. Fixed to the viewport (the screens scroll inside <main>),
 * the panel stays as wide as the app. Closes on the scrim, the close button or Escape.
 */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim/35" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal aria-label={title} className="flex max-h-[88%] w-full max-w-[480px] flex-col rounded-t-[22px] bg-bg shadow-dialog">
        <div className="flex justify-center pt-2">
          <span className="h-[5px] w-9 rounded-full bg-[#d9d8d0]" />
        </div>
        <div className="flex items-center justify-between gap-3 pt-2 pr-3 pl-5">
          <h2 className="font-title text-[20px] leading-6 font-medium text-heading">{title}</h2>
          <button aria-label="Close" onClick={onClose} className="flex size-11 items-center justify-center text-muted">
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="overflow-x-hidden overflow-y-auto px-5 pt-2" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 20px)' }}>
          {children}
        </div>
      </div>
    </div>
  )
}

/** One choice in a sheet: optional leading dot, check on the selected one (44 px+) */
export function SheetOption({ label, on, onClick, dot, ring }: { label: string; on: boolean; onClick: () => void; dot?: string; ring?: string }) {
  return (
    <button
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className="flex h-[52px] w-full items-center gap-3 border-b text-left text-[15px] leading-5 text-ink last:border-b-0"
      style={{ borderColor: PC.divider }}
    >
      {(dot || ring) && (
        <span className="size-[10px] shrink-0 rounded-full" style={dot ? { background: dot } : { border: `1.5px solid ${ring}` }} />
      )}
      <span className={`flex-1 ${on ? 'font-semibold' : ''}`}>{label}</span>
      {on && <Icon name="check" size={18} />}
    </button>
  )
}

/** Dropdown (Figma 55:3017, Closed): white field with a soft drop shadow; opens a short list */
export function Dropdown<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const cur = options.find((o) => o.value === value)
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${label}: ${cur?.label ?? ''}`}
        className={`relative flex items-center gap-[10px] rounded-md bg-card py-[10px] pr-3 pl-4 text-[14px] leading-[18px] font-semibold whitespace-nowrap text-ink ${FIELD_SHADOW} before:absolute before:-inset-y-[3px] before:inset-x-0 before:content-['']`}
      >
        {cur?.label}
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} />
      </button>
      {open && (
        <div role="listbox" aria-label={label} className="absolute top-[46px] left-0 z-30 flex min-w-full flex-col gap-[2px] rounded-[12px] bg-card p-[6px] shadow-dialog">
          {options.map((o) => {
            const on = o.value === value
            return (
              <button
                key={String(o.value)}
                role="option"
                aria-selected={on}
                onClick={() => {
                  onChange(o.value)
                  setOpen(false)
                }}
                className={`flex h-11 items-center justify-between gap-6 rounded-[8px] px-[10px] text-left text-[14px] leading-[18px] whitespace-nowrap text-ink ${on ? 'bg-[#f1f2ee] font-semibold' : ''}`}
              >
                {o.label}
                {on && <Icon name="check" size={16} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** A short confirmation above the tab bar */
export function useToast(): [ReactNode, (text: string, ok?: boolean) => void] {
  const [msg, setMsg] = useState<{ text: string; ok: boolean; n: number } | null>(null)
  useEffect(() => {
    if (!msg) return
    const t = window.setTimeout(() => setMsg(null), 3200)
    return () => window.clearTimeout(t)
  }, [msg])
  const node = msg && (
    <div key={msg.n} className="pointer-events-none fixed inset-x-0 bottom-[104px] z-40 flex justify-center px-5">
      <div role="status" className="flex min-h-11 items-center gap-[10px] rounded-[12px] bg-card px-5 py-3 text-[14px] leading-[18px] font-medium text-ink shadow-dialog">
        <Icon name={msg.ok ? 'check' : 'warning'} size={16} style={{ color: msg.ok ? PC.clearText : PC.elevatedText }} />
        {msg.text}
      </div>
    </div>
  )
  return [node, (text, ok = true) => setMsg({ text, ok, n: Date.now() })]
}

/** Settings row (as on the hub's Settings): title, muted detail, value or control on the right */
export function SetRow({ title, detail, value, onClick, right, danger = false }: { title: string; detail?: ReactNode; value?: ReactNode; onClick?: () => void; right?: ReactNode; danger?: boolean }) {
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className={`text-[14.5px] leading-[18px] font-medium ${danger ? 'text-danger' : 'text-ink'}`}>{title}</span>
        {detail != null && <span className="text-[12.5px] leading-4 text-muted">{detail}</span>}
      </span>
      {value != null && <span className="max-w-[45%] shrink-0 truncate text-right text-[13.5px] leading-[18px] text-muted">{value}</span>}
      {right}
      {onClick && !right && <Icon name="chevron-right" size={16} className="text-muted" />}
    </>
  )
  const cls = 'flex min-h-[60px] w-full items-center gap-3 border-b py-[10px] text-left'
  if (onClick)
    return (
      <button onClick={onClick} className={cls} style={{ borderColor: PC.divider }}>
        {body}
      </button>
    )
  return (
    <div className={cls} style={{ borderColor: PC.divider }}>
      {body}
    </div>
  )
}

/** Labelled text field for the sheets (54 px, as the sign-in field) */
export function Field({ id, label, value, onChange, type = 'text', placeholder, autoFocus, autoComplete }: { id: string; label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; autoFocus?: boolean; autoComplete?: string }) {
  return (
    <div className="flex flex-col gap-[6px]">
      <label htmlFor={id} className="text-[13px] leading-4 font-medium text-muted">
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        inputMode={type === 'tel' ? 'tel' : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="h-[54px] w-full rounded-[15px] border bg-card px-4 text-[17px] text-ink placeholder:text-faint"
        style={{ borderColor: PC.hairline }}
      />
    </div>
  )
}
