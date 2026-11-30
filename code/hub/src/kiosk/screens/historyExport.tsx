import qrcode from 'qrcode-generator'
import { useMemo, useState } from 'react'
import { hubHref } from '../../hub'
import type { ScreenProps } from '../routes'
import { Button, Dialog, Dropdown, Icon } from '../ui'
import { DEMO_EMAIL } from './history.demo'
import { csvName, RANGES, toCsv } from './historyLog'
import { Caption, useRows } from './historyParts'

// Export dialog (Figma 4:145). What works today: CSV data, made here from the log, handed to a
// phone with a QR code (POST /api/exports keeps it 15 minutes; proposed hub endpoint, see report).
// PDF, email, the gas utility link and USB drives stay visible but say "Coming soon".

type Format = 'pdf' | 'csv'
type Dest = 'email' | 'qr' | 'utility' | 'usb'
type Shared = { state: 'working' } | { state: 'ready'; url: string } | { state: 'failed'; csv: string }

const SOON: Record<Format | Dest, string | null> = {
  pdf: 'PDF reports are coming soon. Choose CSV data to export now.',
  csv: null,
  email: 'The hub can’t send email yet. Coming soon: use QR code for now.',
  qr: null,
  utility: 'Sharing with your gas utility is coming soon. Use QR code for now.',
  usb: 'Saving to a USB drive is coming soon. Use QR code for now.',
}

function Soon() {
  return <span className="ml-2 align-[1px] text-[10px] leading-[14px] font-semibold tracking-[0.6px] whitespace-nowrap text-faint uppercase">Coming soon</span>
}

function Radio({ on, title, text, soon, onClick }: { on: boolean; title: string; text: string; soon?: boolean; onClick: () => void }) {
  return (
    <button role="radio" aria-checked={on} onClick={onClick} className="flex w-full items-start gap-3 py-[10px] text-left">
      <span className="flex h-[19px] w-[18px] shrink-0 items-end">
        <span className={`size-[18px] rounded-full ${on ? 'border-[5px] border-ink bg-card' : 'border-[1.5px] border-[#c9cbc5]'}`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px whitespace-nowrap">
        <span className="text-[14.5px] leading-[18px] font-medium text-ink">
          {title}
          {soon && <Soon />}
        </span>
        <span className="text-[12.5px] leading-4 text-muted">{text}</span>
      </span>
    </button>
  )
}

function Destination({ on, icon, title, text, soon, last, onClick }: { on: boolean; icon: string; title: string; text: string; soon?: boolean; last?: boolean; onClick: () => void }) {
  return (
    <button
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`flex w-full items-center gap-[14px] py-[11px] text-left ${last ? '' : 'border-b border-[#e9e7e0]'}`}
    >
      <Icon name={icon} size={20} className={on ? 'text-ink' : 'text-[#66775f]'} />
      <span className="flex min-w-0 flex-1 flex-col gap-px whitespace-nowrap">
        <span className="text-[14.5px] leading-[18px] font-medium text-ink">
          {title}
          {soon && <Soon />}
        </span>
        <span className="truncate text-[12.5px] leading-4 text-muted">{text}</span>
      </span>
      {on && <Icon name="check" size={18} className="text-ink" />}
    </button>
  )
}

/** A QR code as crisp SVG squares (qrcode-generator) */
export function Qr({ text, size }: { text: string; size: number }) {
  const { n, d } = useMemo(() => {
    const q = qrcode(0, 'M')
    q.addData(text)
    q.make()
    const count = q.getModuleCount()
    let path = ''
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (q.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`
    return { n: count, d: path }
  }, [text])
  return (
    <svg role="img" aria-label="QR code" width={size} height={size} viewBox={`-2 -2 ${n + 4} ${n + 4}`} shapeRendering="crispEdges">
      <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#fff" />
      <path d={d} fill="var(--color-ink)" />
    </svg>
  )
}

/** The hub's address as a phone on the same Wi-Fi sees it (the kiosk itself uses localhost) */
function lanUrl(path: string, ip: string | null | undefined) {
  const u = new URL(hubHref(path), window.location.href)
  if (ip && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)) u.hostname = ip
  return u.toString()
}

function download(csv: string, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = name
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}

function Close({ onClick }: { onClick: () => void }) {
  return (
    <button aria-label="Close" onClick={onClick} className="-m-[10px] flex size-10 shrink-0 items-center justify-center text-muted">
      <Icon name="x" size={20} />
    </button>
  )
}

export function ExportDialog(props: ScreenProps & { initialHours: number; onClose: () => void }) {
  const { demo, settings, hub, onClose } = props
  const [hours, setHours] = useState(props.initialHours)
  const [format, setFormat] = useState<Format>(demo ? 'pdf' : 'csv')
  const [dest, setDest] = useState<Dest>(demo ? 'email' : 'qr')
  const [shared, setShared] = useState<Shared | null>(null)
  const { rows, nowMs } = useRows(props, hours)
  const n = rows?.length ?? 0
  const rangeLabel = RANGES.find((r) => r.value === hours)?.label ?? ''
  const blocked = SOON[format] ?? SOON[dest]
  const contact = settings?.alerts.emergency_contact ?? ''
  const email = demo ? DEMO_EMAIL : contact.includes('@') ? contact : 'Send the log to an email address'

  const send = async () => {
    if (!rows || blocked) return
    const csv = toCsv(rows)
    setShared({ state: 'working' })
    if (demo) return setShared({ state: 'ready', url: 'http://haven-hub.local/api/exports/demo.csv' })
    try {
      const r = await fetch(hubHref(`/api/exports?name=${encodeURIComponent(csvName(nowMs))}`), {
        method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: csv, signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) throw new Error(String(r.status))
      const j = (await r.json()) as { url: string }
      setShared({ state: 'ready', url: lanUrl(j.url, hub?.ip) })
    } catch {
      setShared({ state: 'failed', csv })
    }
  }

  const summary = `${n} ${n === 1 ? 'entry' : 'entries'}`

  return (
    <Dialog onClose={onClose} width={736} className="h-[452px] translate-x-[50px] rounded-[22px]! bg-bg!">
      {shared ? (
        <div className="flex h-full flex-col gap-[26px] px-[30px] pt-[26px] pb-6">
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-[3px] whitespace-nowrap">
              <p className="text-[22px] leading-[28px] font-semibold text-ink">{shared.state === 'failed' ? 'QR code not available' : 'Scan to download'}</p>
              <p className="text-[13.5px] leading-[18px] text-[#66775f]">
                {summary} · CSV data · {rangeLabel.toLowerCase()}
              </p>
            </div>
            <Close onClick={onClose} />
          </div>
          <div className="flex min-h-0 flex-1 items-center gap-10">
            {shared.state === 'failed' ? (
              <div className="flex flex-col gap-2">
                <p className="text-[14.5px] leading-5 font-medium text-ink">This hub can’t hand files to a phone yet.</p>
                <p className="max-w-[560px] text-[13.5px] leading-[19px] text-muted">
                  It needs a software update for QR codes. The CSV is ready: if you opened Haven in a computer’s browser, you can download it here.
                </p>
                <div className="pt-2">
                  <Button onClick={() => download(shared.csv, csvName(nowMs))}>Download CSV</Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex size-[248px] shrink-0 items-center justify-center rounded-lg bg-card shadow-lift">
                  {shared.state === 'ready' ? <Qr text={shared.url} size={216} /> : <span className="size-6 rounded-full border-2 border-[#dcdcd6] border-t-ink spin" />}
                </div>
                <div className="flex min-w-0 flex-col gap-[14px]">
                  {['Open the camera on your phone', 'Point it at the code', 'Tap the link to download the CSV'].map((t, i) => (
                    <div key={i} className="flex items-center gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border-[1.5px] border-ink text-[13px] leading-4 font-semibold text-ink">{i + 1}</span>
                      <span className="text-[15px] leading-5 font-medium text-ink">{t}</span>
                    </div>
                  ))}
                  <p className="pt-2 text-[12.5px] leading-[18px] text-muted">
                    Your phone needs to be on the same Wi-Fi as the hub.
                    <br />
                    {demo ? 'Demo: this code points to an example address.' : 'The link works for 15 minutes.'}
                  </p>
                </div>
              </>
            )}
          </div>
          <div className="flex items-center justify-end gap-[18px]">
            <Button variant="ghost" tone="muted" className="w-[120px]" onClick={() => setShared(null)}>
              Back
            </Button>
            <Button className="w-[120px]" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex h-full flex-col gap-[26px] px-[30px] pt-[26px] pb-6">
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-[3px] whitespace-nowrap">
              <p className="text-[22px] leading-[28px] font-semibold text-ink">Export log</p>
              <p className="text-[13.5px] leading-[18px] text-[#66775f]">
                {rows ? summary : 'Counting entries…'} · all rooms · all sensors and actions
              </p>
            </div>
            <Close onClick={onClose} />
          </div>

          <div className="flex min-h-0 flex-1 gap-10">
            <div role="radiogroup" aria-label="Format" className="flex min-w-0 flex-1 flex-col">
              <Caption className="pb-3">Time range</Caption>
              <Dropdown value={hours} options={RANGES} onChange={setHours} align="left" width={318} />
              <Caption className="pt-[22px] pb-3">Format</Caption>
              <Radio on={format === 'pdf'} title="PDF report" text="Summary, charts and the full log" soon onClick={() => setFormat('pdf')} />
              <Radio on={format === 'csv'} title="CSV data" text="Raw readings for technicians and utilities" onClick={() => setFormat('csv')} />
            </div>
            <div role="radiogroup" aria-label="Send to" className="flex min-w-0 flex-1 flex-col">
              <Caption className="pb-3">Send to</Caption>
              <Destination on={dest === 'email'} icon="history-mail" title="Email" text={email} soon onClick={() => setDest('email')} />
              <Destination on={dest === 'qr'} icon="history-qr" title="QR code" text="Scan with a phone to download" onClick={() => setDest('qr')} />
              <Destination on={dest === 'utility'} icon="history-utility" title="Gas utility" text="Share with your utility’s safety program" soon onClick={() => setDest('utility')} />
              <Destination on={dest === 'usb'} icon="history-usb" title="USB drive" text="Save to a drive plugged into the hub" soon last onClick={() => setDest('usb')} />
            </div>
          </div>

          <div className="flex items-center justify-end gap-[18px]">
            {blocked && <p className="min-w-0 flex-1 text-[12.5px] leading-4 text-muted">{blocked}</p>}
            <Button variant="ghost" tone="muted" className="w-[120px]" onClick={onClose}>
              Cancel
            </Button>
            <Button className="w-[120px]" disabled={!!blocked || !rows || !n} onClick={send}>
              {format === 'pdf' ? 'Send PDF' : 'Send CSV'}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
