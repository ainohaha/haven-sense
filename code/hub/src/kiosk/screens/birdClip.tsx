import { useEffect, useState } from 'react'
import { getJson, hubCall } from '../../hub'
import { Button, Dialog } from '../ui'
import { C, SHEET } from './birdParts'

// Test clips for tuning the gas camera (ported from ClipRecorder in src/phone/PhoneApp.tsx, same
// hub calls): record the real scene with a lighter, a spray, someone walking past or nothing at
// all, and mark when the gas really starts and stops. Clips stay on the hub; download them from
// the Haven app on a phone on the home network.

type RecordStatus = { recording: boolean; label?: string; seconds_left?: number; marks?: [number, string][] }
type Clip = { name: string; frames: number; finished: boolean; url: string }
const CLIP_KINDS: [string, string][] = [['lighter', 'Lighter'], ['spray', 'Spray'], ['walk', 'Walk past'], ['still', 'Still room']]

export function BirdClip({ deviceId, birdName, demo, onClose }: { deviceId: string; birdName: string; demo: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<RecordStatus>({ recording: false })
  const [clips, setClips] = useState<Clip[]>([])
  const [error, setError] = useState<string | null>(null)
  const id = encodeURIComponent(deviceId)
  useEffect(() => {
    if (demo) return
    let stop = false
    const tick = async () => {
      try {
        const [st, cl] = await Promise.all([getJson<RecordStatus>(`/api/record/${id}`), getJson<{ clips: Clip[] }>(`/api/clips/${id}`)])
        if (!stop) {
          setStatus(st)
          setClips(cl.clips.slice(0, 3))
        }
      } catch {
        /* hub busy: try again next tick */
      }
    }
    tick()
    const t = window.setInterval(tick, 1000)
    return () => {
      stop = true
      window.clearInterval(t)
    }
  }, [id, demo])
  const call = async (method: string, path: string) => setError(demo ? null : await hubCall(method, path))
  const marks = status.marks ?? []
  const gasOn = marks.filter(([, e]) => e === 'gas_on').length > marks.filter(([, e]) => e === 'gas_off').length

  return (
    <Dialog onClose={status.recording ? undefined : onClose} width={520} className={SHEET}>
      <div className="flex flex-col px-[30px] pt-[26px] pb-[22px]">
        <p className="text-[22px] leading-7 font-semibold text-ink">Record test clip</p>
        <p className="pt-1 text-[14px] leading-5" style={{ color: C.secondary }}>
          {status.recording
            ? `Recording “${status.label}” in the ${birdName.toLowerCase()} · ${Math.ceil(status.seconds_left ?? 0)} s left${gasOn ? ' · gas marked on' : ''}`
            : 'Records 30 s from the camera for detector testing. Keep the view still for the first 10 s, then start the gas and tap Gas on now.'}
        </p>
        <div className="flex flex-wrap gap-2 pt-5">
          {status.recording ? (
            <>
              <Button disabled={gasOn} onClick={() => call('POST', `/api/record/${id}/mark?event=gas_on`)}>
                Gas on now
              </Button>
              <Button disabled={!gasOn} onClick={() => call('POST', `/api/record/${id}/mark?event=gas_off`)}>
                Gas off now
              </Button>
              <Button variant="ghost" tone="danger" onClick={() => call('POST', `/api/record/${id}/stop`)}>
                Stop
              </Button>
            </>
          ) : (
            CLIP_KINDS.map(([label, name]) => (
              <Button key={label} onClick={() => call('POST', `/api/record/${id}?label=${label}&seconds=30`)}>
                {name}
              </Button>
            ))
          )}
        </div>
        {clips.length > 0 && (
          <div className="flex flex-col pt-5">
            {clips.map((c) => (
              <p key={c.name} className="border-b py-2 text-[13px] leading-[18px] text-muted" style={{ borderColor: C.divider }}>
                {c.name.replace(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})\d{2}_/, '$3/$2 $4:$5 · ')} · {c.frames} frames · {c.finished ? 'saved on the hub' : 'recording…'}
              </p>
            ))}
            <p className="pt-2 text-[12.5px] leading-4 text-muted">Download clips from the Haven app on a phone on your home Wi-Fi.</p>
          </div>
        )}
        {error && <p className="pt-3 text-[13.5px] leading-[18px] text-danger-text">{error}</p>}
        <div className="flex justify-end pt-5">
          <Button variant="ghost" tone="muted" className="w-[120px]" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
