'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, confirmDialog, toast } from '@/components/ui'

/** Settings → Two-step sign-in (owners): who has it, the grace days, and resetting a lost phone. Talks only to /api/admin/two-step. */
type Person = { id: string; name: string; role: string | null; required: boolean; enrolled: boolean }
type Data = { graceDays: number; requireInApp: boolean; graceEndsAt: string | null; graceEndsLabel: string | null; maxGraceDays: number; people: Person[] }

const INK = 'text-[#1a1917]'

export default function TwoStepAdminCard() {
  const [data, setData] = useState<Data | null>(null)
  const [days, setDays] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const busyRef = useRef(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/two-step', { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return toast.error('Could not load')
    const d = (await res.json()) as Data
    setData(d)
    setDays(String(d.graceDays))
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  async function send(key: string, method: 'PUT' | 'POST', body: Record<string, unknown>, done: string) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(key)
    try {
      const res = await fetch('/api/admin/two-step', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
      const j = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : { error: 'No connection' }
      if (!res || !res.ok) return toast.error(j.error || 'Could not save')
      toast.success(done)
      await load()
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  async function reset(p: Person) {
    const ok = await confirmDialog({
      title: `Reset two-step sign-in for ${p.name}?`,
      description: 'Their authenticator app and backup codes stop working, they are signed out everywhere and emailed. Next time they sign in they set up their phone again. You need your own two-step sign-in to do this.',
      confirmLabel: 'Reset',
      destructive: true,
    })
    if (ok) await send(`reset:${p.id}`, 'POST', { action: 'reset', userId: p.id }, 'Reset. They will set it up again at their next sign-in.')
  }

  if (!data) return <p className={`text-[16px] ${INK}`}>Loading…</p>

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Time to set it up</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3">
            <p className={`text-[16px] ${INK}`}>People who must use two-step sign-in can keep working this many days before they have to set it up. Counted from the first time anyone in your company was asked.</p>
            <div className="flex items-center gap-3">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={data.maxGraceDays}
                value={days}
                onChange={(e) => setDays(e.target.value)}
                aria-label="Days to set it up"
                className={`w-24 rounded-lg border border-[#8a8780] bg-white px-3 py-2 text-[16px] ${INK}`}
              />
              <span className={`text-[16px] ${INK}`}>days</span>
              <Button className="min-h-[44px]" loading={busy === 'days'} onClick={() => send('days', 'PUT', { graceDays: Number(days) }, 'Saved')}>
                Save
              </Button>
            </div>
            {data.graceEndsAt && data.graceEndsLabel ? (
              <p className={`text-[15px] ${INK}`}>
                {Date.parse(data.graceEndsAt) > Date.now() ? 'Set-up is required for everyone after ' : 'Set-up has been required since '}
                {data.graceEndsLabel}.
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>iPhone app</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3">
            <p className={`text-[16px] ${INK}`}>
              {data.requireInApp
                ? 'On: people who have not set up two-step sign-in cannot use the iPhone app until they do (on the website).'
                : 'Off: people who have not set up two-step sign-in can keep using the iPhone app. Anyone who has set it up must enter their code in the app too.'}
            </p>
            <Button
              variant="secondary"
              className="min-h-[44px] self-start"
              loading={busy === 'app'}
              onClick={() => send('app', 'PUT', { requireInApp: !data.requireInApp }, 'Saved')}
            >
              {data.requireInApp ? 'Stop requiring set-up in the iPhone app' : 'Require two-step set-up in the iPhone app'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>People</CardTitle>
        </CardHeader>
        <CardContent>
          {data.people.length === 0 ? (
            <p className={`text-[16px] ${INK}`}>No one yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[#d6d3cd]">
              {data.people.map((p) => (
                <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className={`text-[16px] font-semibold ${INK}`}>{p.name}</p>
                    <p className={`text-[15px] ${INK}`}>
                      {p.enrolled ? 'Set up' : 'Not set up yet'}
                      {p.required ? ' · Required for their role' : ' · Turned on by choice'}
                    </p>
                  </div>
                  {p.enrolled ? (
                    <Button variant="secondary" className="min-h-[44px]" loading={busy === `reset:${p.id}`} onClick={() => void reset(p)}>
                      Reset (lost phone)
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
