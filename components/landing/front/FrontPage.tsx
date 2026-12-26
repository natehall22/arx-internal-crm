/**
 * PROTOTYPE front page (not live: served only by /dev-harness/front, which is 404 in production).
 * variant "calm": headline with a real screen beside it. variant "house": the animated house is the hero.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { HEADLINE_LINES, LEDE, REASONS, SETUP, TRADES } from './copy'
import PhoneTabs from './PhoneTabs'
import Rows from './Rows'
import { serif } from './fonts'
import HouseHero from './HouseHero'
import PhoneBar from './PhoneBar'
import { CustomerFile, RoofMeasure, Schedule, ThreeViews, TodayScreen } from './Tiles'
import s from './front.module.css'

function Mark() {
  return (
    <Link href="/" className={s.mark}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/arx-mark-cream.png" alt="" width={40} height={50} />
      <span>
        <b>{PRODUCT_NAME}</b>
        <small>CRM for contractors</small>
      </span>
    </Link>
  )
}

const BOOK = <Link href="/trial" className={s.button} data-book>Book a walkthrough</Link>

const Split = ({ title, body, screen }: { title: string; body: string; screen: ReactNode }) => (
  <article className={s.split}>
    <div>
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
    <div className={s.shot}>{screen}</div>
  </article>
)

const TODAY_SPLIT = {
  name: 'Today',
  panel: <Split title="Start the day knowing what needs you" body="The jobs that need you today, and the button that fixes each one." screen={<TodayScreen />} />,
}

const SPLITS = [
  {
    name: 'Customer file',
    panel: (
      <Split
        title="One file for every customer"
        body="Calls, quotes, the signed contract, photos and payments, with the next step at the top. Each person sees only what their role allows."
        screen={<CustomerFile />}
      />
    ),
  },
  {
    name: 'Schedule',
    panel: (
      <Split
        title="A schedule the whole crew can trust"
        body="See who is where this week and what still needs a date. Crews get their day on their phone."
        screen={<Schedule />}
      />
    ),
  },
]

export default function FrontPage({ variant }: { variant: 'calm' | 'house' }) {
  const house = variant === 'house'
  return (
    <main className={`${s.page} ${serif.variable}`} data-light-only>
      <header className={s.header}>
        <div className={s.headerIn}>
          <Mark />
          <nav aria-label="Main navigation">
            <a href="#platform">Product</a>
            <a href="#why">Why us</a>
            <a href="#pricing">Pricing</a>
          </nav>
          <div className={s.headerEnd}>
            <Link href="/login">Sign in</Link>
            <Link href="/trial" className={`${s.button} ${s.headerBook}`}>Book a walkthrough</Link>
          </div>
        </div>
      </header>

      <section className={`${s.hero} ${house ? s.heroHouse : ''}`}>
        <div className={s.heroIn}>
          <div className={s.heroText}>
            <ul className={s.for} aria-label="Built for">
              {TRADES.map((t) => <li key={t.title}>{t.title}</li>)}
            </ul>
            <h1>{HEADLINE_LINES.map((line) => <span key={line}>{line} </span>)}</h1>
            <p className={s.lede}>{LEDE}</p>
            {BOOK}
          </div>
          {house ? (
            <div className={s.houseCol}>
              <HouseHero />
              <p className={s.sample}>Sample data.</p>
            </div>
          ) : (
            <figure className={s.heroShot}>
              <TodayScreen />
              <figcaption>The Today screen. Sample data.</figcaption>
            </figure>
          )}
        </div>
      </section>

      <section className={`${s.band} ${s.white}`} aria-labelledby="trades">
        <div className={s.in}>
          <h2 id="trades">Set up for your kind of work</h2>
          <Rows items={TRADES} className={s.trades} />
        </div>
      </section>

      <section id="platform" className={`${s.band} ${s.cream}`}>
        <div className={s.in}>
          <PhoneTabs label="Screens" tabs={house ? [TODAY_SPLIT, ...SPLITS] : SPLITS} />
          {/* Not on phones: the house at the top already shows the measuring. */}
          <div className={`${s.pane} ${s.wideOnly} ${house ? s.flip : ''}`}>
            <Split
              title="Measure, then quote"
              body="Trace a roof from the aerial for squares, ridge and hips. Lawn companies can measure yards too."
              screen={<RoofMeasure />}
            />
          </div>
        </div>
      </section>

      <section className={`${s.band} ${s.white}`}>
        <div className={s.in}>
          <h2>One job. Three people see their part.</h2>
          <ThreeViews />
        </div>
      </section>

      <section id="why" className={`${s.band} ${s.night}`}>
        <div className={s.in}>
          <h2 className={s.big}>Why {PRODUCT_NAME}</h2>
          <Rows items={REASONS} className={s.reasons} />
        </div>
      </section>

      <section className={`${s.band} ${s.cream}`}>
        <div className={`${s.in} ${s.two}`}>
          <div className={s.statement}>
            <h2>Ask about your business in plain words.</h2>
            <p>Connect your own AI app, such as Claude or ChatGPT. It sees only what you are allowed to see, and nothing changes until you approve it.</p>
          </div>
          <AskBox />
        </div>
      </section>

      <section id="pricing" className={`${s.band} ${s.white}`}>
        <div className={`${s.in} ${s.two}`}>
          <div>
            <h2>Pricing</h2>
            <p className={s.price}><b>$35</b> per person, per month</p>
            <p className={s.startup}><span>One-time startup</span><b>$1,200</b></p>
            {BOOK}
          </div>
          <div>
            <p className={s.kickerLine}>The startup covers</p>
            <ul className={s.setup}>
              {SETUP.map((x) => (
                <li key={x.title}>
                  <h3>{x.title}</h3>
                  <p>{x.body}</p>
                </li>
              ))}
            </ul>
            <p className={s.extra}>Need something we don’t have? We price it with you first.</p>
          </div>
        </div>
      </section>

      <section className={`${s.band} ${s.night} ${s.close}`}>
        <div className={s.in}>
          <h2 className={s.big}>First we learn how you work.</h2>
          <p className={s.intro}>A walkthrough is a working session: how leads come in, where jobs get stuck, and how sales hands off to the crews.</p>
          {BOOK}
        </div>
      </section>

      <footer className={s.footer}>
        <div className={s.in}>
          <Mark />
          <div>
            <a href="#platform">Product</a>
            <a href="#why">Why us</a>
            <a href="#pricing">Pricing</a>
            <Link href="/login">Sign in</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
          </div>
          <p>© {new Date().getFullYear()} {PRODUCT_NAME}</p>
        </div>
      </footer>
      <PhoneBar />
    </main>
  )
}
