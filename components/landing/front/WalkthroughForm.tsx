'use client'

/**
 * "Book a walkthrough", the new look of /trial: same request route, spam limits and hidden field as the old form
 * (app/api/trial-signup), plus what the visitor does. Nothing is stored: the route sends one email.
 */
import Link from 'next/link'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import { TRADES } from './copy'
import { serif } from './fonts'
import { TRADE_CHOICES } from './trade-choices'
import s from './trial.module.css'

const EMPTY = { firstName: '', lastName: '', email: '', phone: '', companyName: '', trade: '', teamSize: '1-5 people', currentCrm: '', howDidYouHear: '', trial_hp_ref_7q: '' }
type Fields = typeof EMPTY

export default function WalkthroughForm() {
  const [form, setForm] = useState<Fields>(EMPTY)
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'unsure' | 'busy'>('idle')

  // The trade picked on the front page arrives as ?trade=<id>.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('trade')
    const trade = TRADES.find((t) => t.id === id)?.label
    if (trade) setForm((f) => ({ ...f, trade }))
  }, [])

  const bind = (key: keyof Fields) => ({ name: key, value: form[key], onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value })) })

  async function send(e: FormEvent) {
    e.preventDefault()
    setState('sending')
    try {
      const res = await fetch('/api/trial-signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      // a gateway giving up may come after the email went: only the route's own refusal says nothing reached us
      setState(res.ok ? 'sent' : res.status === 429 ? 'busy' : res.status === 502 || res.status === 504 ? 'unsure' : 'failed')
    } catch {
      // the connection dropped: it may or may not have arrived
      setState('unsure')
    }
  }

  const field = (label: string, control: ReactNode) => (
    <label className={s.field}>
      <span>{label}</span>
      {control}
    </label>
  )

  return (
    <main className={`${s.page} ${serif.variable}`} data-light-only>
      <header className={s.header}>
        <Link href="/" className={s.logo}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/capitol/arx-capitol-logo-white.svg" width={680} height={101} alt={PRODUCT_NAME} />
        </Link>
        <Link href="/login">Sign in</Link>
      </header>
      <div className={s.body}>
        {state === 'sent' ? (
          <div role="status">
            {/* eslint-disable-next-line no-restricted-syntax -- a public marketing page, not an app page title (PageHeader) */}
            <h1>Got it.</h1>
            <p className={s.lead}>Your walkthrough request is in. We’ll email or call you to set a time.</p>
            <Link href="/" className={s.back}>Back to the front page</Link>
          </div>
        ) : (
          <>
            <div>
              {/* eslint-disable-next-line no-restricted-syntax -- a public marketing page, not an app page title (PageHeader) */}
              <h1>Book a walkthrough</h1>
              <p className={s.lead}>Tell us about your business and we’ll show you how {PRODUCT_NAME} would carry one of your jobs.</p>
            </div>
            <form onSubmit={send} className={s.form}>
              <div aria-hidden="true" className={s.trap}>
                <input type="text" tabIndex={-1} autoComplete="off" data-lpignore="true" data-1p-ignore="true" data-form-type="other" aria-hidden="true" {...bind('trial_hp_ref_7q')} />
              </div>
              <div className={s.two}>
                {field('First name', <input required autoComplete="given-name" {...bind('firstName')} />)}
                {field('Last name', <input required autoComplete="family-name" {...bind('lastName')} />)}
              </div>
              {field('Email', <input required type="email" autoComplete="email" {...bind('email')} />)}
              {field('Phone', <input required type="tel" autoComplete="tel" {...bind('phone')} />)}
              {field('Company', <input required autoComplete="organization" placeholder="Your company" {...bind('companyName')} />)}
              {field(
                'What do you do?',
                <select required {...bind('trade')}>
                  <option value="">Choose one</option>
                  {TRADE_CHOICES.map((t) => <option key={t}>{t}</option>)}
                </select>,
              )}
              {field(
                'How many people',
                <select {...bind('teamSize')}>
                  {['1-5 people', '6-15 people', '16-30 people', '31-50 people', '50+ people'].map((n) => <option key={n}>{n}</option>)}
                </select>,
              )}
              {field('What you use now (optional)', <input {...bind('currentCrm')} />)}
              {state === 'failed' ? <p role="alert" className={s.alert}>Your request did not send. Nothing reached us. Please try again.</p> : null}
              {state === 'unsure' ? <p role="alert" className={s.alert}>We couldn’t confirm your request went through. Please try again.</p> : null}
              {state === 'busy' ? <p role="alert" className={s.alert}>Too many requests from here just now. Nothing was sent. Please try again later.</p> : null}
              <button type="submit" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Request my walkthrough'}</button>
              <p className={s.fine}>
                By sending this you agree to our <Link href="/terms">Terms of Service</Link> and <Link href="/privacy">Privacy Policy</Link>.
              </p>
            </form>
          </>
        )}
      </div>
    </main>
  )
}
