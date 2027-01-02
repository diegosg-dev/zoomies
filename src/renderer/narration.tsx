import { useEffect, useRef, useState } from 'preact/hooks'
import { TAKE_SECONDS } from '../shared/audio/narration'
import { clock } from '../shared/edit/timeAxis'
import { MOST_PLAN_TITLE, type VideoPlan } from '../shared/plans'
import type { EditorSession } from './editorSession'
import { api, messageOf, micId, mics, plans, refreshDevices } from './store'
import { Dialog, Icon, IconButton } from './ui'

type Target =
  | { session?: never; plan?: never; onSaved(): void }
  | { session: EditorSession; plan?: never }
  | { plan: VideoPlan; session?: never }

export function Voiceover(target: Target) {
  const [start, setStart] = useState<number | null>(null)
  const { session, plan } = target
  const existing = plan?.take ?? session?.project.value.narration
  const open = () => {
    session?.player.value?.pause()
    const at = session?.time.value.t ?? 0
    setStart(session && at >= session.finishedDuration.value - 0.05 ? 0 : at)
  }
  const ready = !!session?.player.value
  useEffect(() => {
    if (ready && session?.openVoiceover) {
      session.openVoiceover = false
      open()
    }
  }, [session, ready])
  return (
    <>
      <button
        type="button"
        class={session || plan ? 'button' : 'button primary'}
        disabled={!!session && !session.player.value}
        onClick={open}
      >
        <Icon name="mic" />
        {existing ? 'Voiceover' : 'Record voice'}
      </button>
      {start !== null && <TakeDialog target={target} start={start} close={() => setStart(null)} />}
    </>
  )
}

function TakeDialog({ target, start, close }: { target: Target; start: number; close(): void }) {
  const { session, plan } = target
  const player = session?.player.value
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Blob | null>(null)
  const [url, setUrl] = useState('')
  const [device, setDevice] = useState(micId.value ?? '')
  const [source, setSource] = useState('')
  const review = useRef<HTMLAudioElement>(null)
  const alive = useRef(true)
  const recorder = useRef<MediaRecorder | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const existing = session?.project.value.narration
  const limit = Math.min(TAKE_SECONDS, session ? session.finishedDuration.value - start : TAKE_SECONDS)
  const available = plans.value.plans.filter((p) => p.take)
  const script = plan ? [plan.topics.trim(), plan.idea.trim()].filter(Boolean).join('\n\n') : ''

  const stop = () => {
    window.clearInterval(timer.current)
    if (recorder.current?.state === 'recording') recorder.current.stop()
    recorder.current?.stream.getTracks().forEach((t) => t.stop())
    if (session) {
      player?.pause()
      player?.seek(start)
    }
  }
  useEffect(() => {
    void refreshDevices()
    return () => {
      alive.current = false
      stop()
    }
  }, [])
  useEffect(() => {
    if (!draft) return
    const next = URL.createObjectURL(draft)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [draft])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const listen = (id: string) =>
    run(async () => {
      setDraft(null)
      const bytes = await api.planTake(id)
      setDraft(new Blob([new Uint8Array(bytes)], { type: 'audio/webm' }))
    })
  const record = () =>
    run(async () => {
      review.current?.pause()
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...(device ? { deviceId: { exact: device } } : {}), channelCount: 1, noiseSuppression: true }
      })
      try {
        if (!alive.current) return
        const mic = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 })
        recorder.current = mic
        const chunks: Blob[] = []
        let failed = false
        mic.ondataavailable = (event) => chunks.push(event.data)
        mic.onerror = () => {
          failed = true
        }
        mic.onstop = () => {
          if (!alive.current) return
          stop()
          setRecording(false)
          const blob = new Blob(chunks, { type: 'audio/webm' })
          if (failed || !blob.size) setError('No audio captured. Check the microphone and try again.')
          else setDraft(blob)
        }
        player?.seek(start)
        await player?.play(true)
        if (!alive.current) {
          player?.pause()
          return
        }
        mic.start()
        setDraft(null)
        setSource('')
        setElapsed(0)
        setRecording(true)
        const began = performance.now()
        timer.current = window.setInterval(() => {
          const seconds = (performance.now() - began) / 1000
          setElapsed(seconds)
          if (seconds >= limit || (session && !session.playing.value)) stop()
        }, 50)
      } finally {
        if (recorder.current?.state !== 'recording') {
          stream.getTracks().forEach((track) => track.stop())
          player?.pause()
        }
      }
    })
  const save = (take: Blob | null) =>
    run(async () => {
      const bytes = take ? new Uint8Array(await take.arrayBuffer()) : null
      if (session) {
        const file = bytes && (await api.saveNarration(session.dir, bytes))
        session.edit((p) => ({ ...p, narration: file ? { file, start, gain: 1 } : undefined }))
      } else if (plan) {
        plans.value = await api.setPlanTake(plan.id, bytes)
      } else {
        plans.value = await api.setPlanTake(null, bytes, title.trim() || 'Voiceover ' + new Date().toLocaleString())
        target.onSaved()
      }
      close()
    })

  return (
    <Dialog
      label="Voiceover"
      class={recording && session ? 'taking-voice' : 'small voice-dialog'}
      onClose={() => {
        if (recording) stop()
        else if (!busy) close()
      }}
    >
      {recording && script && <pre class="voice-script">{script}</pre>}
      {recording ? (
        <footer>
          <Icon name="mic" />
          <b class="tabular">
            Recording {clock(elapsed, 1)} / {clock(limit)}
          </b>
          <button type="button" class="button primary" onClick={stop}>
            Stop
          </button>
        </footer>
      ) : (
        <>
          <header>
            <h2>{plan ? plan.title : 'Voiceover'}</h2>
            <IconButton icon="x" label="Close" onClick={() => !busy && close()} />
          </header>
          {!session && !plan && (
            <input
              class="rename"
              aria-label="Voiceover name"
              placeholder="Voiceover name (optional)"
              maxLength={MOST_PLAN_TITLE}
              value={title}
              onInput={(e) => setTitle(e.currentTarget.value)}
            />
          )}
          <p>
            {session
              ? `Start at ${clock(start, 1)}. The video plays muted while you record. Audio ends with the video.`
              : plan
                ? 'Record just your voice. You can add this take to a video later.'
                : 'Save your voice as a new plan. You can add it to a video later.'}{' '}
            Up to 5 minutes.
          </p>
          {script && <pre class="voice-script">{script}</pre>}
          <select aria-label="Microphone" disabled={busy} value={device} onChange={(e) => setDevice(e.currentTarget.value)}>
            <option value="">Default microphone</option>
            {mics.value.map((m, i) => (
              <option key={m.deviceId} value={m.deviceId}>
                {m.label || `Microphone ${i + 1}`}
              </option>
            ))}
          </select>
          <button type="button" class="button" disabled={busy} onClick={record}>
            <Icon name="mic" />
            {draft ? 'Record again' : 'Start recording'}
          </button>
          {session && available.length > 0 && (
            <select
              aria-label="Voice from a planned video"
              disabled={busy}
              value={source}
              onChange={(e) => {
                const id = e.currentTarget.value
                setSource(id)
                if (id) void listen(id)
                else setDraft(null)
              }}
            >
              <option value="">Choose a planned voiceover…</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
          {plan?.take && !draft && (
            <button type="button" class="button" disabled={busy} onClick={() => listen(plan.id)}>
              Listen to saved take
            </button>
          )}
          {draft && url && <audio ref={review} controls src={url} aria-label="Review take" />}
          {(existing || plan?.take) && <p>Saving replaces the current voiceover.</p>}
          {error && <p role="alert">{error}</p>}
          <footer>
            {(existing || plan?.take) && (
              <button type="button" class="button quiet" disabled={busy} onClick={() => save(null)}>
                Remove voiceover
              </button>
            )}
            <button type="button" class="button primary" disabled={!draft || busy} onClick={() => save(draft)}>
              {busy ? 'Working…' : 'Save take'}
            </button>
          </footer>
        </>
      )}
    </Dialog>
  )
}
