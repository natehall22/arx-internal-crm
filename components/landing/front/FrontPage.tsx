/**
 * PROTOTYPE front page (not live: served only by /dev-harness/front, which is 404 in production).
 * The product is the picture, and a five-way trade switch rewrites every sample on the page. The switch is radio buttons and
 * CSS only (front.module.css), so it works from the keyboard, never moves on its own and needs no JavaScript.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { balance, HEADLINE_LINES, LEDE, money, SETUP, TRADES, type Trade } from './copy'
import { serif } from './fonts'
import Motion from './Motion'
import PhoneBar from './PhoneBar'
import { FilePiece, Lines, Wall, WeekPiece } from './pieces'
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
  { q: 'Who is working where today?', a: t.others.map(([what, when]) => `${what} (${when})`).join(', ') + '.' },
  { q: 'Who still owes us money?', a: `${t.customer} ${money(balance(t))}, Ortiz $1,150 and Hale $420.` },
  { q: `What has ${t.customer} paid?`, a: `${money(t.deposit)} of ${money(t.price)}. ${money(balance(t))} is still owed.` },
  { q: `Add a note for ${t.customer}: call first.`, a: 'Ready to add it. It is saved only when you tap Approve.' },
]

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
      </header>

      <section className={s.open}>
        <div className={s.picture}>
          <ByTrade>{(t) => <Wall t={t} />}</ByTrade>
          <label className={s.pause}>
            <input type="checkbox" />
            <span>Pause motion</span>
          </label>
          <p className={s.sample}>Sample data</p>
        </div>
        <div className={s.words}>
          <div>
            <p className={s.eyebrow}>Built by contractors, used every day in the field.</p>
            <h1>{HEADLINE_LINES.map((line) => <span key={line}>{line} </span>)}</h1>
            <p className={s.lede}>{LEDE}</p>
            {BOOK}
          </div>
        </div>
        <fieldset className={s.switch}>
          <legend className={s.hidden}>Show this page for your kind of business</legend>
          <span className={s.switchSay} aria-hidden="true">Show it for</span>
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
          <div className={s.say}>
            <h2>One customer file, from first call to final invoice.</h2>
            <p>Every call, note, photo, price and payment stays with the customer, with the next step at the top.</p>
          </div>
          <div className={s.show}><ByTrade>{(t) => <FilePiece t={t} />}</ByTrade></div>
        </article>
        <article className={`${s.split} ${s.flip}`} data-rise="">
          <div className={s.say}>
            <ByTrade>
              {(t) => (
                <>
                  <h2>Give it a {t.worker} and a day.</h2>
                  <p>The whole week in one place. Each {t.worker} gets its day on a phone.</p>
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
        <div className={s.picture}>
          <ByTrade>{(t) => <Wall t={t} from={4} />}</ByTrade>
          <label className={s.pause}>
            <input type="checkbox" />
            <span>Pause motion</span>
          </label>
        </div>
      </section>

      <section id="features" className={`${s.features} ${s.white}`}>
        <h2 data-rise="">What it does.</h2>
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
