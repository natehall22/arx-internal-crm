/**
 * The front page: the product is built into it (a dark panel with a picture per trade, then its real screens), and a five-way trade switch rewrites every
 * sample on the page. The switch is radio buttons and CSS only (front.module.css), so it works from the keyboard, never moves on
 * its own and needs no JavaScript.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { balance, CUSTOM_WORK, DOORS, EVERYONE, money, MOVING, paidToDate, pastDue, PLANS, TRADES, type Line, type Trade } from './copy'
import { serif } from './fonts'
import Motion from './Motion'
import PhoneBar from './PhoneBar'
import BookLink from './BookLink'
import DoorMap from './DoorMap'
import HeroArt from './HeroArt'
import Record from './Record'
import RouteCard from './RouteCard'
import Screens, { Schedule } from './Screens'
import Showing from './Showing'
import s from './front.module.css'

/** The logo as drawn (public/brand/capitol), white on the dark bar and black once the bar turns white. Never retyped. */
export function Logo() {
  return (
    <Link href="/" className={s.mark}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={s.onDark} src="/brand/capitol/arx-capitol-logo-white.svg" width={680} height={101} alt={PRODUCT_NAME} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={s.onLight} src="/brand/capitol/arx-capitol-logo-black.svg" width={680} height={101} alt={PRODUCT_NAME} />
    </Link>
  )
}

/** The mark alone, as one thin gold line that draws once: the brand's curve answering the gold route in the trade pictures. */
function Curve() {
  return (
    <svg className={s.curve} viewBox="0 0 154.66 79.07" aria-hidden="true" focusable="false">
      <path pathLength={1} d="M2 77.07C100.98 75.03 97.32 5.83 152.66 2C53.68 4.04 57.33 73.24 2 77.07Z" />
      <path pathLength={1} d="M46.03 65.69C79.44 56.61 90.28 22.17 108.62 13.37C75.22 22.46 64.38 56.9 46.03 65.69Z" />
    </svg>
  )
}

const BOOK = <BookLink className={s.button} />

/** All five trades are on the page; the switch decides which one shows. */
const ByTrade = ({ children }: { children: (t: Trade) => ReactNode }) => (
  <>
    {TRADES.map((t) => (
      <div key={t.id} data-trade={t.id}>{children(t)}</div>
    ))}
  </>
)

/** Each question is one the connector can answer, with only what it returns: the schedule, the money-owed report, invoices, and adding a note. */
const asks = (t: Trade) => [
  { q: 'Who is past due?', a: `${pastDue(t)}.`, record: { title: 'Money past due', lines: t.due as Line[] } },
  {
    q: `What has ${t.customer} paid?`,
    a: `${money(paidToDate(t))} of ${money(t.price)}. The other ${money(balance(t))} is not due yet.`,
    record: {
      title: `${t.customer} · ${t.number} · as of Mar 11`,
      lines: [
        ['Total', money(t.price)],
        ...(t.paid ?? [['Deposit', t.agreed, t.deposit] as const]).map(([what, date, amount]): Line => [`${what} paid ${date}`, money(amount), 'good']),
        ['Balance, not due yet', money(balance(t))],
      ] as Line[],
    },
  },
  { q: t.todayAsk, a: t.todayAnswer, record: { title: t.todayTitle ?? 'Today’s schedule · Thu, Mar 11', lines: t.today } },
  {
    q: `Add a note for ${t.customer}: call first.`,
    a: 'Ready to add it. It is saved only when you tap Approve.',
    record: { title: 'Note to add', lines: [['Customer', t.customer], ['Note', 'Call first.'], ['Saved', 'Not yet: waiting for you', 'wait']] as Line[] },
  },
]

export default function FrontPage() {
  return (
    <main className={`${s.page} ${serif.variable}`} data-light-only>
      <Motion />
      {/* Buttons that only work with JavaScript are not offered without it. */}
      <noscript><style>{'[data-needs-js]{display:none!important}[data-lines]>*:not(button){display:block!important}'}</style></noscript>
      <header className={s.header} data-bar>
        <div className={s.headerIn}>
          <Logo />
          <nav aria-label="Main navigation">
            <a href="#product">How it works</a>
            <a href="#features">Features</a>
            <a href="#pricing">Pricing</a>
          </nav>
          <div className={s.headerEnd}>
            <Link href="/login">Sign in</Link>
            <BookLink className={`${s.button} ${s.headerBook}`} mark={false} />
          </div>
        </div>
        <Showing />
      </header>

      <section className={s.open} data-opening>
        <fieldset className={s.switch}>
          <legend className={s.hidden}>Show this page for your kind of business</legend>
          <span className={s.switchSay} aria-hidden="true">Choose your trade</span>
          {TRADES.map((t, i) => (
            <label key={t.id}>
              <input type="radio" name="trade" id={`t-${t.id}`} defaultChecked={i === 0} />
              <span>
                <b>{t.label}</b>
                {t.id === 'service' ? <small>Plumbing, HVAC, electric</small> : null}
              </span>
            </label>
          ))}
        </fieldset>
        <div className={s.words}>
          <div className={`${s.stack} ${s.eyebrow}`}>
            {TRADES.map((t) => <p key={t.id} data-card={t.id}>{t.who}</p>)}
          </div>
          {/* eslint-disable-next-line no-restricted-syntax -- the sales page's headline, not an app page title (PageHeader) */}
          <h1>
            <span className={s.stack}>
              {TRADES.map((t) => (
                <span key={t.id} data-card={t.id}>{t.headline.map((line) => <span key={line}>{line} </span>)}</span>
              ))}
            </span>
          </h1>
          <div className={s.stack}>
            {TRADES.map((t) => <p key={t.id} className={s.say} data-card={t.id}>{t.say}</p>)}
          </div>
          <div className={s.book}>
            {BOOK}
            <p>Bring us the job that slipped through.</p>
          </div>
        </div>
        <div className={s.stage}>
          <div className={s.picture}>
            <HeroArt trades={TRADES.map(({ id, picture, stops }) => ({ id, picture, stops }))} />
          </div>
          <div className={s.stack}>
            {TRADES.map((t) => <div key={t.id} data-card={t.id}><RouteCard t={t} /></div>)}
          </div>
        </div>
      </section>

      <section id="product" className={s.product}>
        {/* #platform and #why are the old page's links: they still land. */}
        <span id="platform" className={s.anchor} />
        <div className={s.wide} data-rise="">
          <div className={s.head}>
            <h2>Every job, from first call to final invoice.</h2>
            <p>Every call, note, photo, price and payment stays with the customer.</p>
          </div>
          <ByTrade>{(t) => <Record t={t} />}</ByTrade>
        </div>
      </section>

      <section className={s.schedule}>
        <ByTrade>
          {(t) => (
            <div className={s.wide}>
              <div className={s.head}>
                <h2>Give it a {t.column ?? t.worker} and a day.</h2>
                <p>One column for each {t.column ?? t.worker}. Each {t.column ?? t.worker} gets their day on a phone.</p>
              </div>
              <Schedule t={t} />
            </div>
          )}
        </ByTrade>
        <div className={`${s.wide} ${s.midBook}`}>
          <div>
            <p>Built by contractors who run on it every day.</p>
            <p>Your customers and prices stay yours. We never sell them or market to them.</p>
          </div>
          {BOOK}
        </div>
      </section>

      <section id="features" className={s.features}>
        <span id="why" className={s.anchor} />
        <div className={s.wide}>
          <h2 data-rise="">Everyone sees their part.</h2>
          <ByTrade>{(t) => <Screens t={t} />}</ByTrade>
          <ByTrade>
            {(t) => (
              <ul className={s.rows}>
                {t.rows.map((r) => (
                  <li key={r.name} data-rise="">
                    <h3>{r.name}</h3>
                    <p>{r.line}</p>
                  </li>
                ))}
              </ul>
            )}
          </ByTrade>
        </div>
      </section>

      <section id="door-to-door" className={s.doors}>
        <div className={`${s.wide} ${s.doorsIn}`} data-rise="">
          <div className={s.doorHead}>
            <h2>{DOORS.title}</h2>
            <p>{DOORS.say}</p>
          </div>
          <DoorMap />
          <div className={s.doorWords}>
            <ul>
              {DOORS.points.map((x) => (
                <li key={x.title}>
                  <h3>{x.title}</h3>
                  <p>{x.body}</p>
                </li>
              ))}
            </ul>
            <p className={s.doorNote}>{DOORS.offline}</p>
            <a href="#pricing" className={s.doorPrice}>{DOORS.price}</a>
          </div>
        </div>
      </section>

      <section className={s.asking}>
        <div className={s.wide} data-rise="">
          <div className={s.askWords}>
            <h2>Ask your business in plain words.</h2>
            <p>Connect your own AI app, such as Claude or ChatGPT, once your company switches it on. It sees only what you are allowed to see, and nothing changes until you approve it.</p>
          </div>
          <ByTrade>{(t) => <AskBox asks={asks(t)} />}</ByTrade>
        </div>
      </section>

      <section className={s.moving}>
        <div className={s.wide} data-rise="">
          <h2>We help you move in.</h2>
          <ul>
            {MOVING.map((m) => (
              <li key={m.title}>
                <h3>{m.title}</h3>
                <p>{m.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="pricing" className={s.pricing}>
        <div className={s.priceIn} data-rise="">
          <h2>Pricing</h2>
          <p className={s.everyone}>{EVERYONE}</p>
          {PLANS.map((x) => (
            <div key={x.name} className={s.priceRow}>
              <p className={s.figure}>{x.price}</p>
              <div>
                <h3 className={s.plan}>{x.name}</h3>
                <p className={s.per}>per month</p>
                <p className={s.covers}>{x.body}</p>
                {x.setup ? <p className={s.fee}>{x.setup}</p> : null}
              </div>
            </div>
          ))}
          <p className={s.customWork}>{CUSTOM_WORK}</p>
          <div className={s.priceBook}>{BOOK}</div>
        </div>
      </section>

      <section className={s.close}>
        <div className={s.closeIn} data-rise="">
          <div className={s.closeWords}>
            <h2>Bring us the job that slipped through.</h2>
            <p>In a walkthrough we follow it from the first call to the final invoice, and show you how {PRODUCT_NAME} would carry it.</p>
            {BOOK}
          </div>
          <Curve />
        </div>
      </section>

      <footer className={s.footer}>
        <Logo />
        <div>
          <a href="#product">How it works</a>
          <a href="#pricing">Pricing</a>
          <Link href="/login">Sign in</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
        </div>
        <p>CRM for contractors · © {new Date().getFullYear()} {PRODUCT_NAME}</p>
      </footer>
      <PhoneBar />
    </main>
  )
}
