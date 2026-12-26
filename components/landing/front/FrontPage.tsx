/**
 * PROTOTYPE front page (not live: served only by /dev-harness/front, which is 404 in production).
 * The product is the picture, and a five-way trade switch rewrites every sample on the page. The switch is radio buttons and
 * CSS only (front.module.css), so it works from the keyboard, never moves on its own and needs no JavaScript.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { balance, HEADLINE_LINES, money, SETUP, TRADES, type Trade } from './copy'
import { serif } from './fonts'
import Motion from './Motion'
import PhoneBar from './PhoneBar'
import { CrewPhone, FilePiece, HeroCard, Lines, OfficeScreen, OwnerScreen, Wall, WeekPiece } from './pieces'
import Showing from './Showing'
import s from './front.module.css'

function Mark() {
  return (
    <Link href="/" className={s.mark}>
      <span className={s.shield}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.onDark} src="/brand/arx-mark-cream.png" alt="" width={36} height={45} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={s.onLight} src="/brand/arx-shield.png" alt="" width={105} height={70} />
      </span>
      <span>
        <b>{PRODUCT_NAME}</b>
        <small>CRM for contractors</small>
      </span>
    </Link>
  )
}

const BOOK = <Link href="/trial" className={s.button} data-book>Book a walkthrough</Link>

/** All four trades are on the page; the switch decides which one shows. */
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

const Pause = ({ id, className }: { id: string; className: string }) => (
  <label className={`${s.pause} ${className}`}>
    <input type="checkbox" id={id} aria-label="Pause motion" />
    <span aria-hidden="true" />
  </label>
)

export default function FrontPage() {
  return (
    <main className={`${s.page} ${serif.variable}`} data-light-only>
      <Motion />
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
          <p className={s.eyebrow}>Built by contractors.</p>
          <h1>{HEADLINE_LINES.map((line) => <span key={line}>{line} </span>)}</h1>
          <div className={s.stack}>
            {TRADES.map((t) => <p key={t.id} className={s.say} data-card={t.id}>{t.say}</p>)}
          </div>
          <div className={s.book}>{BOOK}</div>
        </div>
        <div className={s.stage}>
          <div className={s.backdrop}>
            <ByTrade>{(t) => <Wall t={t} />}</ByTrade>
          </div>
          <div className={`${s.stack} ${s.front}`}>
            {TRADES.map((t) => <div key={t.id} data-card={t.id}><HeroCard t={t} /></div>)}
          </div>
        </div>
        <Pause id="pause-top" className={s.pauseTop} />
        <fieldset className={s.switch}>
          <legend className={s.hidden}>Show this page for your kind of business</legend>
          <span className={s.switchSay} aria-hidden="true">What do you do?</span>
          {TRADES.map((t, i) => (
            <label key={t.id}>
              <input type="radio" name="trade" id={`t-${t.id}`} defaultChecked={i === 0} />
              <span>{t.label}</span>
            </label>
          ))}
        </fieldset>
      </section>

      <section id="product" className={`${s.splits} ${s.white}`}>
        <article className={s.split} data-rise="">
          <div className={s.tell}>
            <h2>Open one file. See the whole job.</h2>
            <p>Every call, note, photo, price and payment stays with the customer, with the next step at the top.</p>
          </div>
          <div className={s.show}><ByTrade>{(t) => <FilePiece t={t} />}</ByTrade></div>
        </article>
        <article className={`${s.split} ${s.flip}`} data-rise="">
          <div className={s.tell}>
            <ByTrade>
              {(t) => (
                <>
                  <h2>Give it a {t.worker} and a day.</h2>
                  <p>The whole week in one place. Each {t.worker} gets their day on a phone.</p>
                </>
              )}
            </ByTrade>
          </div>
          <div className={s.show}><ByTrade>{(t) => <WeekPiece t={t} />}</ByTrade></div>
        </article>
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
          <p className={s.underWall}><span>Sample data</span><Pause id="pause-ask" className={s.pauseAsk} /></p>
        </div>
      </section>

      <section id="features" className={`${s.features} ${s.white}`}>
        <h2 data-rise="">Three people. Each sees their part.</h2>
        <fieldset className={s.who}>
          <legend className={s.hidden}>Who is looking</legend>
          {VIEWS.map((v, i) => (
            <label key={v.id}>
              <input type="radio" name="who" id={`w-${v.id}`} defaultChecked={i === 0} />
              <span>{v.name}</span>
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
            <div className={s.rows}>
              {t.rows.map((r) => (
                <details key={r.name}>
                  <summary>
                    <h3>{r.name}</h3>
                    <span>{r.line}</span>
                    <i aria-hidden="true" />
                  </summary>
                  <div className={s.detail}><Lines lines={r.detail} /></div>
                </details>
              ))}
            </div>
          )}
        </ByTrade>
      </section>

      <section id="pricing" className={s.pricing}>
        <div className={s.two} data-rise="">
          <div>
            <h2>Pricing</h2>
            <p className={s.price}><b>$35</b> per person, per month</p>
            <p className={s.startup}><span>One-time startup</span><b>$1,200</b></p>
            <div className={s.priceBook}>{BOOK}</div>
          </div>
          <div>
            <p className={s.kicker}>The startup covers</p>
            <ul className={s.setup}>
              {SETUP.map((x) => (
                <li key={x.title}>
                  <b>{x.title}</b>
                  <p>{x.body}</p>
                </li>
              ))}
            </ul>
            <p className={s.extra}>Need something we don’t have? We price it with you first.</p>
          </div>
        </div>
      </section>

      <section className={s.close}>
        <div data-rise="">
          <h2>First we learn how you work.</h2>
          <p>A walkthrough is a working session: how leads come in, where jobs get stuck, and how work reaches your crews.</p>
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
