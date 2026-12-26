/**
 * The front page: the product is built into it (a dark panel with a drawing per trade), and a five-way trade switch rewrites every
 * sample on the page. The switch is radio buttons and CSS only (front.module.css), so it works from the keyboard, never moves on
 * its own and needs no JavaScript.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { balance, money, SETUP, TRADES, type Trade } from './copy'
import { serif } from './fonts'
import Motion from './Motion'
import PhoneBar from './PhoneBar'
import { CrewPhone, DayColumns, FilePiece, HeroPanel, OfficeScreen, OwnerScreen, Wall } from './pieces'
import Showing from './Showing'
import s from './front.module.css'

function Mark() {
  return (
    <Link href="/" className={s.mark}>
      <span className={s.shield}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.onDark} src="/brand/arx-mark-cream.png" alt="" width={36} height={45} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.onLight} src="/brand/shield-bar.png" alt="" width={105} height={70} />
      </span>
      <span>
        <b>{PRODUCT_NAME}</b>
        <small>CRM for contractors</small>
      </span>
    </Link>
  )
}

const BOOK = <Link href="/trial" className={s.button} data-book>Book a walkthrough</Link>

/** All five trades are on the page; the switch decides which one shows. */
const ByTrade = ({ children }: { children: (t: Trade) => ReactNode }) => (
  <>
    {TRADES.map((t) => (
      <div key={t.id} data-trade={t.id}>{children(t)}</div>
    ))}
  </>
)

/** Each question is one the connector can answer: the schedule, the money-owed report, invoices, and adding a note. */
const asks = (t: Trade) => [
  { q: 'Who is working where today?', a: t.todayAnswer },
  { q: 'Who is past due?', a: `${t.pastDue}.` },
  { q: `What has ${t.customer} paid?`, a: `${money(t.deposit)} of ${money(t.price)}. The other ${money(balance(t))} is not due yet.` },
  { q: `Add a note for ${t.customer}: call first.`, a: 'Ready to add it. It is saved only when you tap Approve.' },
]

const VIEWS = [
  { id: 'office', name: 'Office', title: 'The office', body: 'Who needs what today.', Screen: OfficeScreen },
  { id: 'crew', name: 'Crew', title: 'The crew', body: 'The day on a phone. No prices.', Screen: CrewPhone },
  { id: 'owner', name: 'Owner', title: 'The owner', body: 'What each job leaves you.', Screen: OwnerScreen },
]

const Pause = ({ id }: { id: string }) => (
  <label className={s.pause}>
    <input type="checkbox" id={id} aria-label="Pause motion" />
    <span aria-hidden="true" />
  </label>
)

export default function FrontPage() {
  return (
    <main className={`${s.page} ${serif.variable}`} data-light-only>
      <Motion />
      {/* Buttons that only work with JavaScript are not offered without it. */}
      <noscript><style>{'[data-needs-js]{display:none!important}'}</style></noscript>
      <header className={s.header} data-bar>
        <div className={s.headerIn}>
          <Mark />
          <nav aria-label="Main navigation">
            <a href="#product">Product</a>
            <a href="#features">What it does</a>
            <a href="#pricing">Pricing</a>
          </nav>
          <div className={s.headerEnd}>
            <Link href="/login">Sign in</Link>
            <Link href="/trial" className={`${s.button} ${s.headerBook}`}>Book a walkthrough</Link>
          </div>
        </div>
        <Showing />
      </header>

      <section className={s.open} data-opening>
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
          <div className={s.book}>{BOOK}</div>
        </div>
        <div className={s.stage}>
          <div className={s.stack}>
            {TRADES.map((t) => <div key={t.id} data-card={t.id}><HeroPanel t={t} /></div>)}
          </div>
          <div className={s.sample}>
            <span>Sample data</span>
            <Pause id="pause-top" />
          </div>
        </div>
        <fieldset className={s.switch}>
          <legend className={s.hidden}>Show this page for your kind of business</legend>
          <span className={s.switchSay} aria-hidden="true">What do you do?</span>
          {TRADES.map((t, i) => (
            <label key={t.id}>
              <input type="radio" name="trade" id={`t-${t.id}`} defaultChecked={i === 0} />
              <span>
                <b>{t.label}</b>
                {t.id === 'service' ? <small>Plumbing, HVAC, electrical, drain</small> : null}
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      <section id="product" className={`${s.splits} ${s.white}`}>
        {/* #platform and #why are the old page's links: they still land. */}
        <span id="platform" className={s.anchor} />
        <article className={s.split} data-rise="">
          <div className={s.tell}>
            <h2>Every job, from first call to final invoice.</h2>
            <p>Every call, note, photo, price and payment stays with the customer, with the next step at the top.</p>
          </div>
          <div className={s.show}><ByTrade>{(t) => <FilePiece t={t} />}</ByTrade></div>
        </article>
      </section>

      <section className={`${s.schedule} ${s.white}`}>
        <ByTrade>
          {(t) => (
            <div className={s.wide} data-rise="">
              <div className={s.schedHead}>
                <h2>Give it a {t.worker} and a day.</h2>
                <p>One column for each {t.worker}. Each {t.worker} gets their day on a phone.</p>
              </div>
              <p className={s.date}>Tuesday, Mar 16</p>
              <DayColumns t={t} />
            </div>
          )}
        </ByTrade>
      </section>

      <section className={s.asking}>
        <div className={s.askWords} data-rise="">
          <h2>Ask your business in plain words.</h2>
          <p>Connect your own AI app, such as Claude or ChatGPT. It sees only what you are allowed to see, and nothing changes until you approve it.</p>
          <ByTrade>{(t) => <AskBox asks={asks(t)} />}</ByTrade>
        </div>
        <div className={s.askSide}>
          <div className={s.askWall}>
            <ByTrade>{(t) => <Wall t={t} />}</ByTrade>
          </div>
          <p className={s.underWall}><Pause id="pause-ask" /></p>
        </div>
      </section>

      <section id="features" className={`${s.features} ${s.white}`}>
        <span id="why" className={s.anchor} />
        <h2 data-rise="">Three people. Each sees their part.</h2>
        <fieldset className={s.who}>
          <legend className={s.hidden}>Who is looking</legend>
          {VIEWS.map((v, i) => (
            <label key={v.id}>
              <input type="radio" name="who" id={`w-${v.id}`} defaultChecked={i === 0} />
              {v.id === 'crew' ? <span><ByTrade>{(t) => <>{t.worker === 'tech' ? 'Tech' : 'Crew'}</>}</ByTrade></span> : <span>{v.name}</span>}
            </label>
          ))}
        </fieldset>
        <div className={s.views}>
          {VIEWS.map(({ id, title, body, Screen }) => (
            <article key={id} data-who={id} data-rise="">
              {id === 'crew' ? <ByTrade>{(t) => <h3>The {t.worker}</h3>}</ByTrade> : <h3>{title}</h3>}
              <p>{body}</p>
              <ByTrade>{(t) => <Screen t={t} />}</ByTrade>
            </article>
          ))}
        </div>
        <ByTrade>
          {(t) => (
            <ul className={s.rows}>
              {t.rows.map((r) => (
                <li key={r.name}>
                  <h3>{r.name}</h3>
                  <p>{r.line}</p>
                </li>
              ))}
            </ul>
          )}
        </ByTrade>
      </section>

      <section id="pricing" className={s.pricing}>
        <div className={s.priceIn} data-rise="">
          <h2>Pricing</h2>
          <div className={s.priceRow}>
            <p className={s.figure}>$35</p>
            <p className={s.per}>per person, per month</p>
          </div>
          <div className={s.priceRow}>
            <p className={s.figure}>$1,200</p>
            <div>
              <p className={s.per}>one time, to start. It covers:</p>
              <ul className={s.setup}>
                {SETUP.map((x) => (
                  <li key={x.title}><b>{x.title}.</b> {x.body}</li>
                ))}
              </ul>
            </div>
          </div>
          <div className={s.priceBook}>{BOOK}</div>
        </div>
      </section>

      <section className={s.close}>
        <div data-rise="">
          <h2>Bring us the job that slipped through.</h2>
          <p>In a walkthrough we follow it from the first call to the final invoice, and show you how {PRODUCT_NAME} would carry it.</p>
          <p className={s.built}>Built by contractors.</p>
          {BOOK}
        </div>
      </section>

      <footer className={s.footer}>
        <Mark />
        <div>
          <a href="#product">Product</a>
          <a href="#pricing">Pricing</a>
          <Link href="/login">Sign in</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
        </div>
        <p>© {new Date().getFullYear()} {PRODUCT_NAME}</p>
      </footer>
      <PhoneBar />
    </main>
  )
}
