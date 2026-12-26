/**
 * PROTOTYPE front page (not live: served only by /dev-harness/front, which is 404 in production).
 * variant "calm": headline with a real screen beside it. variant "house": the animated house is the hero.
 */
import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/product'
import AskBox from './AskBox'
import { HEADLINE_LINES, LEDE, REASONS, SETUP, TRADES } from './copy'
import { serif } from './fonts'
import HouseHero from './HouseHero'
import PhoneBar from './PhoneBar'
import { CustomerFile, RoofMeasure, Schedule, TileWall, TodayScreen } from './Tiles'
import s from './front.module.css'

function Mark() {
  return (
    <Link href="/" className={s.mark}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/arx-mark-cream.png" alt="" width={32} height={40} />
      <span>{PRODUCT_NAME}</span>
    </Link>
  )
}

const BOOK = <Link href="/trial" className={s.button} data-book>Book a walkthrough</Link>

const SPLITS = [
  {
    title: 'One file for every customer',
    body: 'Calls, quotes, the signed contract, photos and payments. The next step is at the top, so anyone who picks it up knows what to do.',
    screen: <CustomerFile />,
  },
  {
    title: 'A schedule the whole crew can trust',
    body: 'See who is where this week and what still needs a date. Crews get their day on their phone.',
    screen: <Schedule />,
  },
  {
    title: 'Measure, then quote',
    body: 'Trace a roof from the aerial for squares, ridge, hips and waste. Lawn companies can measure yards too.',
    screen: <RoofMeasure />,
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
            <p className={s.for}>CRM for roofers, landscapers, exterior cleaners and home builders</p>
            <h1>{HEADLINE_LINES.map((line) => <span key={line}>{line} </span>)}</h1>
            <p className={s.lede}>{LEDE}</p>
            {BOOK}
          </div>
          {house ? (
            <HouseHero />
          ) : (
            <figure className={s.heroShot}>
              <TodayScreen />
              <figcaption>The Today screen, with sample data</figcaption>
            </figure>
          )}
        </div>
      </section>

      <section className={`${s.band} ${s.white}`} aria-labelledby="trades">
        <div className={s.in}>
          <h2 id="trades">Set up for your kind of work</h2>
          <ul className={s.trades}>
            {TRADES.map((t) => (
              <li key={t.name}>
                <h3>{t.name}</h3>
                <p>{t.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="platform" className={`${s.band} ${s.cream}`}>
        <div className={s.in}>
          {house ? (
            <article className={s.split}>
              <div>
                <h3>Start the day knowing what needs you</h3>
                <p>Overdue money, jobs with no date and quotes waiting for an answer, in one short list.</p>
              </div>
              <div className={s.shot}><TodayScreen /></div>
            </article>
          ) : null}
          {SPLITS.map((x) => (
            <article key={x.title} className={s.split}>
              <div>
                <h3>{x.title}</h3>
                <p>{x.body}</p>
              </div>
              <div className={s.shot}>{x.screen}</div>
            </article>
          ))}
        </div>
      </section>

      <section className={`${s.band} ${s.white}`}>
        <div className={`${s.in} ${s.wallGrid}`}>
          <div className={s.statement}>
            <h2>Office, field and owner see the same job.</h2>
            <p>Each person sees only what their role allows.</p>
            <p className={s.sample}>Sample data</p>
          </div>
          <TileWall />
        </div>
      </section>

      <section id="why" className={`${s.band} ${s.night}`}>
        <div className={s.in}>
          <h2 className={s.big}>Built by a roofing company.</h2>
          <p className={s.intro}>We run our own storm and insurance roofing business on it every day.</p>
          <ul className={s.reasons}>
            {REASONS.map((r) => (
              <li key={r.title}>
                <h3>{r.title}</h3>
                <p>{r.body}</p>
              </li>
            ))}
          </ul>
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
            <h2>One price. No tiers.</h2>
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
