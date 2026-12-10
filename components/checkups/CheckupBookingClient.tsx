'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import CompanyMark from '@/components/CompanyMark'
import { dayLabel, hmLabel } from '@/lib/checkup-booking'
import type { BookedWhen, BookingPageState } from '@/lib/checkup-self-booking'

type Company = { name: string; phone: string; logoHref: string | null } | null
type Day = { date: string; slots: Array<{ start: string; end: string }> }
type View =
  | { kind: 'loading' }
  | { kind: 'pick'; days: Day[] }
  | { kind: 'unavailable' }
  | { kind: 'booked'; booked: BookedWhen; justNow: boolean }
  | { kind: 'closed' }

const INK = 'text-[#2c2c2a]'

/** "Tuesday, Jan 6 at 10:00 AM" (no time = the day only). */
function whenText(b: BookedWhen): string {
  return b.start ? `${dayLabel(b.date)} at ${hmLabel(b.start)}` : dayLabel(b.date)
}

function shortDay(ymd: string): { weekday: string; date: string } {
  const d = new Date(`${ymd}T12:00:00Z`)
  return {
    weekday: new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(d),
    date: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d),
  }
}

/** "Call us at …" as a big tap target (44px+). No phone on file: a plain "please contact us". */
function CallLine({ company, lead }: { company: Company; lead: string }) {
  if (!company?.phone) return <p className={`text-base ${INK}`}>{lead} Please contact us.</p>
  return (
    <div className="flex flex-col gap-2">
      <p className={`text-base ${INK}`}>{lead}</p>
      <a href={`tel:${company.phone.replace(/[^\d+]/g, '')}`} className={`inline-flex min-h-[48px] items-center justify-center self-start rounded-ui border-2 border-[#2c2c2a] bg-white px-5 text-base font-semibold ${INK}`}>
        Call us at {company.phone}
      </a>
    </div>
  )
}

/** Days shown before "More days" (about two working weeks). */
const FIRST_DAYS = 9

/**
 * The customer's booking page: pick a day → pick a time → confirm → "You're booked for …". Light page with dark text
 * everywhere (color-scheme light, every text color explicit) so a phone in dark mode never turns text pale.
 */
export default function CheckupBookingClient({ token, state, company }: { token: string; state: BookingPageState; company: Company }) {
  const [view, setView] = useState<View>(() =>
    state.state === 'booked' ? { kind: 'booked', booked: state.booked, justNow: false } : state.state === 'closed' ? { kind: 'closed' } : { kind: 'loading' }
  )
  const [day, setDay] = useState<string | null>(null)
  const [time, setTime] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const timesRef = useRef<HTMLElement | null>(null)
  const [allDays, setAllDays] = useState(false)
  const reloaded = useRef(false)

  const loadSlots = useCallback(async () => {
    setView({ kind: 'loading' })
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(token)}`, { cache: 'no-store' })
      const data = (await res.json().catch(() => ({}))) as { days?: Day[]; unavailable?: boolean; notOpen?: boolean }
      // Booked or closed since the page was made (another tab, the office): the page itself shows which, once.
      if (data.notOpen) {
        if (!reloaded.current) {
          reloaded.current = true
          return window.location.reload()
        }
        return setView({ kind: 'closed' })
      }
      if (!res.ok || data.unavailable || !Array.isArray(data.days)) return setView({ kind: 'unavailable' })
      setView({ kind: 'pick', days: data.days })
      setDay((d) => (d && data.days?.some((x) => x.date === d) ? d : data.days?.[0]?.date ?? null))
      setTime(null)
    } catch {
      setView({ kind: 'unavailable' })
    }
  }, [token])

  useEffect(() => {
    if (state.state === 'open') void loadSlots()
  }, [state.state, loadSlots])

  async function confirm() {
    if (inFlight.current || !day || !time) return
    inFlight.current = true // armed before the first await: a double tap sends once
    setSending(true)
    setNotice(null)
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: day, start: time }) })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; booked?: BookedWhen; alreadyBooked?: boolean; taken?: boolean; unavailable?: boolean; notOpen?: boolean; error?: string }
      if (res.ok && data.booked) return setView({ kind: 'booked', booked: data.booked, justNow: true })
      if (data.alreadyBooked && data.booked) return setView({ kind: 'booked', booked: data.booked, justNow: false })
      if (data.notOpen) return setView({ kind: 'closed' })
      if (data.unavailable) return setView({ kind: 'unavailable' })
      if (res.status === 429) return setNotice(data.error || 'Too many tries. Please wait a few minutes.')
      setNotice('That time was just taken. Please pick another.')
      await loadSlots()
    } catch {
      setNotice('We could not book that. Please try again.')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  const address = state.state === 'inactive' ? null : state.address
  const title = state.state === 'open' || state.state === 'booked' ? state.title : null
  const days = view.kind === 'pick' ? view.days : []
  const shownDays = allDays ? days : days.slice(0, FIRST_DAYS)
  const slots = days.find((d) => d.date === day)?.slots ?? []

  return (
    <main className={`min-h-[100dvh] bg-white ${INK}`} style={{ colorScheme: 'light' }}>
      <div className="mx-auto flex max-w-lg flex-col gap-5 px-4 pb-32 pt-6">
        {company && (
          <header className="flex items-center">
            <CompanyMark name={company.name} logoHref={company.logoHref} />
          </header>
        )}

        {state.state === 'inactive' ? (
          <section className="flex flex-col gap-2">
            <h1 className={`text-2xl font-bold ${INK}`}>This link is not active</h1>{/* ui-ok: customer page title, no staff PageHeader */}
            <p className={`text-base ${INK}`}>Please contact the company that sent it.</p>
          </section>
        ) : (
          <>
            <section className="flex flex-col gap-1">
              <h1 className={`text-2xl font-bold ${INK}`}>{/* ui-ok: customer page title, no staff PageHeader */}
                {view.kind === 'booked' ? (view.justNow ? 'You’re booked' : 'Your visit is booked') : view.kind === 'closed' ? 'Nothing to book' : `Book your ${title ?? 'visit'}`}
              </h1>
              {address && <p className={`text-base ${INK}`}>For your home at <span className="font-semibold">{address}</span></p>}
            </section>

            {view.kind === 'booked' && (
              <section className="flex flex-col gap-3 rounded-ui border-2 border-[#2c2c2a] bg-white p-4">
                <p className={`text-xl font-bold ${INK}`}>{view.justNow ? 'You’re booked for ' : 'Booked for '}{whenText(view.booked)}</p>
                <CallLine company={company} lead="Need to change it?" />
              </section>
            )}

            {view.kind === 'closed' && <CallLine company={company} lead="There’s nothing to book on this link right now. Questions?" />}

            {view.kind === 'unavailable' && (
              <section className="flex flex-col gap-2 rounded-ui border border-[#2c2c2a] bg-white p-4">
                <p className={`text-lg font-semibold ${INK}`}>Online booking isn’t available right now.</p>
                <CallLine company={company} lead="We’ll find a time with you." />
              </section>
            )}

            {view.kind === 'loading' && <p className={`text-base ${INK}`} role="status">Finding open times…</p>}

            {view.kind === 'pick' && days.length === 0 && (
              <section className="flex flex-col gap-2">
                <p className={`text-lg font-semibold ${INK}`}>No open times in the next few weeks.</p>
                <CallLine company={company} lead="We’ll find a time with you." />
              </section>
            )}

            {view.kind === 'pick' && days.length > 0 && (
              <>
                <section aria-labelledby="pick-day" className="flex flex-col gap-2">
                  <h2 id="pick-day" className={`text-lg font-semibold ${INK}`}>1. Pick a day</h2>
                  <div className="grid grid-cols-3 gap-2">
                    {shownDays.map((d) => {
                      const s = shortDay(d.date)
                      const on = d.date === day
                      return (
                        <button
                          key={d.date}
                          type="button"
                          aria-pressed={on}
                          onClick={() => {
                            setDay(d.date)
                            setTime(null)
                            setNotice(null)
                            // Bring the times into view (on a small phone they sit below the fold).
                            requestAnimationFrame(() => timesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
                          }}
                          className={`flex min-h-[56px] flex-col items-center justify-center rounded-ui border-2 px-1 text-base ${on ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : `border-[#2c2c2a] bg-white ${INK}`}`}
                        >
                          <span className="font-semibold">{s.weekday}</span>
                          <span>{s.date}</span>
                        </button>
                      )
                    })}
                  </div>
                  {!allDays && days.length > FIRST_DAYS && (
                    <button type="button" onClick={() => setAllDays(true)} className={`min-h-[48px] rounded-ui border-2 border-[#2c2c2a] bg-white px-4 text-base font-semibold ${INK}`}>
                      More days
                    </button>
                  )}
                </section>

                {day && (
                  <section ref={timesRef} aria-labelledby="pick-time" className="flex scroll-mt-4 flex-col gap-2">
                    <h2 id="pick-time" className={`text-lg font-semibold ${INK}`}>2. Pick a time on {dayLabel(day)}</h2>
                    <div className="grid grid-cols-3 gap-2">
                      {slots.map((s) => {
                        const on = s.start === time
                        return (
                          <button
                            key={s.start}
                            type="button"
                            aria-pressed={on}
                            onClick={() => {
                              setTime(s.start)
                              setNotice(null)
                            }}
                            className={`min-h-[48px] rounded-ui border-2 px-1 text-base font-semibold ${on ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : `border-[#2c2c2a] bg-white ${INK}`}`}
                          >
                            {hmLabel(s.start)}
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )}

                {notice && <p role="alert" className={`rounded-ui border-2 border-[#2c2c2a] bg-white p-3 text-base font-semibold ${INK}`}>{notice}</p>}

                <div className="fixed inset-x-0 bottom-0 border-t border-[#2c2c2a] bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                  <div className="mx-auto max-w-lg">
                    <button
                      type="button"
                      disabled={!day || !time || sending}
                      onClick={() => void confirm()}
                      className={`min-h-[52px] w-full rounded-ui px-4 text-lg font-bold ${day && time && !sending ? 'bg-[#2c2c2a] text-white' : `border-2 border-[#2c2c2a] bg-[#f2f1ee] ${INK}`}`}
                    >
                      {sending ? 'Booking…' : day && time ? `3. Book ${dayLabel(day)} at ${hmLabel(time)}` : '3. Pick a day and time'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  )
}
