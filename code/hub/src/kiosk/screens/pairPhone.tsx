import { useEffect, useState } from 'react'
import { hubHref } from '../../hub'
import { Button, Dialog } from '../ui'
import { Qr } from './historyExport'
import { DialogActions, DialogText } from './settingsParts'

// Settings > Household > Add a phone: a one-time code (10 min, one phone) for the Haven app.
// The phone scans the QR (or types the code) and joins this home with no account. Only this
// screen can make codes (POST /api/pair answers localhost only).

type Pair = { code: string; url: string | null; expires_in: number }

export function PairPhoneDialog({ onClose, demo }: { onClose: () => void; demo?: boolean }) {
  const [pair, setPair] = useState<Pair | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [left, setLeft] = useState(0)
  const [n, setN] = useState(0) // "New code" bumps this

  useEffect(() => {
    let stop = false
    setPair(null)
    setError(null)
    if (demo) {
      setPair({ code: 'ABCD-2345', url: 'https://haven.example/#pair=ABCD2345', expires_in: 600 })
      setLeft(600)
      return
    }
    fetch(hubHref('/api/pair'), { method: 'POST', signal: AbortSignal.timeout(15000) })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}))
        if (stop) return
        if (!r.ok) return setError(j.error ?? 'The hub could not make a code.')
        setPair(j as Pair)
        setLeft((j as Pair).expires_in)
      })
      .catch(() => !stop && setError('The hub did not answer.'))
    return () => {
      stop = true
    }
  }, [n, demo])

  useEffect(() => {
    if (!pair) return
    const t = window.setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000)
    return () => window.clearInterval(t)
  }, [pair])

  const expired = !!pair && left <= 0
  return (
    <Dialog onClose={onClose} width={560}>
      <DialogText title="Add a phone">
        {error ? (
          <p>{error}</p>
        ) : !pair ? (
          <p>Making a code…</p>
        ) : (
          <div className="flex items-center gap-6">
            {pair.url && !expired && (
              <span className="shrink-0 rounded-lg bg-white p-2">
                <Qr text={pair.url} size={168} />
              </span>
            )}
            <div className="flex min-w-0 flex-col gap-2">
              <p>{pair.url ? 'Scan with the phone’s camera, or type this code in the Haven app:' : 'Type this code in the Haven app on the phone:'}</p>
              <p className={`font-mono text-[34px] leading-10 font-semibold tracking-[3px] ${expired ? 'text-muted line-through' : 'text-ink'}`}>{pair.code}</p>
              <p className="text-[13px] text-muted">
                {expired ? 'This code has run out. Make a new one.' : `Works for one phone, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more.`}
              </p>
            </div>
          </div>
        )}
      </DialogText>
      <DialogActions>
        {(error || expired) && <Button variant="ghost" onClick={() => setN((x) => x + 1)}>New code</Button>}
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  )
}
