import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './ui'

// Text entry for the hub: the Pi's touchscreen has no physical keyboard, so a focused TextField
// docks an on-screen QWERTY keyboard along the bottom of the 1024 x 600 screen (Figma 23:1757
// shows the field itself: caps label, value on a 1.5 px ink underline, blue caret).
//
//   <TextField label="Room name" value={name} onChange={setName} />
//
// Only one field edits at a time; tapping outside the field and keyboard, or Done, closes it.
// A real keyboard also works while a field is focused (handy on a desktop).

// ---------------------------------------------------------------- which field is editing

let active: string | null = null
const listeners = new Set<() => void>()
const setActive = (id: string | null) => {
  if (active === id) return
  active = id
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const useActive = () => useSyncExternalStore(subscribe, () => active)

/** The kiosk's 1024 x 600 screen box (its offset size ignores the fit-to-window scale) */
function screenOf(el: HTMLElement | null): HTMLElement {
  for (let n = el; n; n = n.parentElement) if (n.offsetWidth === 1024 && n.offsetHeight === 600) return n
  return document.body
}

// ---------------------------------------------------------------- field

export function TextField({
  value, onChange, label, placeholder, autoFocus, maxLength = 60, secret, onEditing, onDone, className = '',
}: {
  value: string
  onChange: (v: string) => void
  label?: string
  placeholder?: string
  autoFocus?: boolean
  maxLength?: number
  secret?: boolean // show dots (passwords)
  onEditing?: (on: boolean) => void // the keyboard opened or closed (e.g. to lift a dialog above it)
  onDone?: () => void // Done pressed
  className?: string
}) {
  const id = useId()
  const editing = useActive() === id
  const fieldRef = useRef<HTMLButtonElement>(null)
  const kbRef = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (autoFocus) setActive(id)
    return () => {
      if (active === id) setActive(null)
    }
  }, [autoFocus, id])

  useEffect(() => {
    if (editing) setHost(screenOf(fieldRef.current))
    onEditing?.(editing)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])

  // tap outside the field and the keyboard: stop editing
  useEffect(() => {
    if (!editing) return
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (fieldRef.current?.contains(t) || kbRef.current?.contains(t)) return
      setActive(null)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [editing])

  // latest value for the key handlers
  const val = useRef(value)
  val.current = value
  const type = (s: string) => {
    const next = (val.current + s).slice(0, maxLength)
    val.current = next
    onChange(next)
  }
  const back = () => {
    const next = Array.from(val.current).slice(0, -1).join('')
    val.current = next
    onChange(next)
  }
  const done = () => {
    setActive(null)
    onDone?.()
  }

  // a physical keyboard, when there is one
  useEffect(() => {
    if (!editing) return
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Backspace') back()
      else if (e.key === 'Enter' || e.key === 'Escape') done()
      else if (e.key.length === 1) type(e.key === "'" ? '’' : e.key)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])

  const shown = secret ? '•'.repeat(Array.from(value).length) : value
  return (
    <div className={`flex w-full flex-col gap-2 ${className}`}>
      {label && <p className="text-[11px] leading-[14px] font-semibold tracking-[0.88px] whitespace-nowrap text-faint uppercase">{label}</p>}
      <button
        ref={fieldRef}
        type="button"
        aria-label={label}
        onClick={() => setActive(id)}
        className={`-mt-[6px] flex min-h-10 w-full items-end gap-[2px] overflow-hidden border-b-[1.5px] pt-[6px] pb-[10px] text-left ${editing || value ? 'border-ink' : 'border-[#d9d7cf]'}`}
      >
        {shown ? (
          <span className="truncate text-[20px] leading-6 font-semibold text-ink">{shown}</span>
        ) : (
          !editing && placeholder && <span className="truncate text-[20px] leading-6 font-normal text-faint">{placeholder}</span>
        )}
        {editing && <span className="caret h-6 w-[2px] shrink-0 bg-fair" />}
      </button>
      {editing && host && createPortal(<Keys ref={kbRef} empty={!value} onType={type} onBack={back} onDone={done} />, host)}
      <style>{'@keyframes haven-caret{0%,50%{opacity:1}50.01%,100%{opacity:0}}.caret{animation:haven-caret 1.05s step-end infinite}'}</style>
    </div>
  )
}

// ---------------------------------------------------------------- keyboard

type Layer = 'abc' | '123' | 'sym'

const ROWS: Record<Layer, string[][]> = {
  abc: [
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '’'],
    ['z', 'x', 'c', 'v', 'b', 'n', 'm', '-'],
  ],
  '123': [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['-', '/', ':', ';', '(', ')', '&', '@', '"', '’'],
    ['.', ',', '?', '!', '+', '#', '_', '='],
  ],
  sym: [
    ['[', ']', '{', '}', '%', '^', '*', '<', '>', '~'],
    ['\\', '|', '$', '€', '£', '`', "'", '·', '°', '§'],
    ['.', ',', '?', '!', '+', '#', '_', '='],
  ],
}

const KEY = 'flex h-[46px] items-center justify-center rounded-sm text-ink shadow-[0_1px_1px_#26302a14] active:bg-[#dfe3da]'

function Keys({ ref, empty, onType, onBack, onDone }: {
  ref: React.Ref<HTMLDivElement>
  empty: boolean
  onType: (s: string) => void
  onBack: () => void
  onDone: () => void
}) {
  const [layer, setLayer] = useState<Layer>('abc')
  const [shift, setShift] = useState<'off' | 'once' | 'lock'>(empty ? 'once' : 'off')
  const lastShift = useRef(0)
  const repeat = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(repeat.current), [])
  // sentence case: a capital after the field is cleared
  useEffect(() => {
    if (empty) setShift((s) => (s === 'lock' ? s : 'once'))
  }, [empty])

  const press = (fn: () => void) => (e: React.PointerEvent) => {
    e.preventDefault()
    fn()
  }
  const letter = (k: string) => {
    onType(layer === 'abc' && shift !== 'off' ? k.toUpperCase() : k)
    if (shift === 'once') setShift('off')
  }
  const tapShift = () => {
    if (layer !== 'abc') return setLayer(layer === '123' ? 'sym' : '123')
    const now = Date.now()
    if (now - lastShift.current < 350) setShift('lock')
    else setShift(shift === 'off' ? 'once' : 'off')
    lastShift.current = now
  }
  const startBack = (e: React.PointerEvent) => {
    e.preventDefault()
    onBack()
    const again = (ms: number) => {
      repeat.current = window.setTimeout(() => {
        onBack()
        again(70)
      }, ms)
    }
    again(450)
  }
  const stopBack = () => window.clearTimeout(repeat.current)
  const rows = ROWS[layer]
  const upper = layer === 'abc' && shift !== 'off'

  return (
    <div
      ref={ref}
      role="group"
      aria-label="Keyboard"
      className="kb-in absolute inset-x-0 bottom-0 z-50 flex flex-col gap-[7px] border-t border-line bg-sidebar px-3 pt-[10px] pb-3 shadow-[0_-10px_30px_-12px_#26302a2e]"
    >
      {rows.slice(0, 2).map((row, i) => (
        <div key={i} className="grid grid-cols-10 gap-[7px]">
          {row.map((k) => (
            <button key={k} type="button" onPointerDown={press(() => letter(k))} className={`${KEY} bg-card text-[19px] leading-6 font-medium`}>
              {upper ? k.toUpperCase() : k}
            </button>
          ))}
        </div>
      ))}
      <div className="grid grid-cols-[repeat(20,minmax(0,1fr))] gap-[7px]">
        <button
          type="button"
          aria-label={layer === 'abc' ? 'Shift' : layer === '123' ? 'More symbols' : 'Numbers'}
          aria-pressed={upper}
          onPointerDown={press(tapShift)}
          className={`${KEY} col-span-2 text-[14px] font-semibold ${upper ? 'bg-card' : 'bg-[#dde2d8]'}`}
        >
          {layer === 'abc' ? (
            <span className="relative">
              <Icon name="birds-shift" size={22} />
              {shift === 'lock' && <span className="absolute -bottom-[3px] left-[5px] h-[2px] w-3 rounded bg-ink" />}
            </span>
          ) : layer === '123' ? '#+=' : '123'}
        </button>
        {rows[2].map((k) => (
          <button key={k} type="button" onPointerDown={press(() => letter(k))} className={`${KEY} col-span-2 bg-card text-[19px] leading-6 font-medium`}>
            {upper ? k.toUpperCase() : k}
          </button>
        ))}
        <button type="button" aria-label="Delete" onPointerDown={startBack} onPointerUp={stopBack} onPointerLeave={stopBack} onPointerCancel={stopBack} className={`${KEY} col-span-2 bg-[#dde2d8]`}>
          <Icon name="birds-backspace" size={22} />
        </button>
      </div>
      <div className="grid grid-cols-10 gap-[7px]">
        <button type="button" onPointerDown={press(() => setLayer(layer === 'abc' ? '123' : 'abc'))} className={`${KEY} col-span-2 bg-[#dde2d8] text-[14px] font-semibold`}>
          {layer === 'abc' ? '123' : 'ABC'}
        </button>
        <button type="button" aria-label="Space" onPointerDown={press(() => onType(' '))} className={`${KEY} col-span-5 bg-card text-[13px] text-muted`}>
          space
        </button>
        <button type="button" onPointerDown={press(() => onType(layer === 'abc' ? '.' : ','))} className={`${KEY} col-span-1 bg-card text-[19px] font-medium`}>
          {layer === 'abc' ? '.' : ','}
        </button>
        <button type="button" onPointerDown={press(onDone)} className={`${KEY} col-span-2 bg-card text-[15px] font-semibold`}>
          Done
        </button>
      </div>
      <style>{'@keyframes haven-kb-in{from{transform:translateY(100%)}to{transform:none}}.kb-in{animation:haven-kb-in .16s ease-out}'}</style>
    </div>
  )
}
