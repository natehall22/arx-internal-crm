/**
 * The app's own screens, redrawn in HTML/CSS with the app's words and layout (Today: components/today; customer file header:
 * components/customer-file/FileHeader + Stepper; schedule: /ops/schedule), all showing the one made-up job (copy.ts JOB).
 */
import { Check, ChevronLeft, ChevronRight, CircleDollarSign, Hammer } from 'lucide-react'

import { JOB } from './copy'
import PhoneTabs from './PhoneTabs'
import s from './front.module.css'

const Pill = ({ tone, children }: { tone: 'blue' | 'gray'; children: React.ReactNode }) => <span className={`${s.pill} ${s[tone]}`}>{children}</span>

export function TodayScreen() {
  return (
    <div className={s.app}>
      <div className={s.appCard}>
        <b className={s.appTitle}>Good morning, Sam.</b>
        <span>Thursday, Mar 11</span>
      </div>
      <div className={s.appCard}>
        <b className={s.appH}>1 thing needs you</b>
        <div className={s.need}>
          <span className={s.icon} aria-hidden="true"><Hammer size={18} strokeWidth={1.75} /></span>
          <span className={s.grow}>
            <b>{JOB.name}</b>
            <span>Crew soon, materials not ordered</span>
            <span>{JOB.number}</span>
          </span>
          <span className={s.gold}>Order</span>
        </div>
      </div>
      <div className={s.appCard}>
        <div className={s.between}>
          <b className={s.appH}>Schedule</b>
          <span className={s.toggle}><span>Today</span><b>Week</b></span>
        </div>
        <div className={s.stop}>
          <b>Tue 16<br />7:00 AM</b>
          <span className={s.grow}>
            <b>{JOB.street}</b>
            <span>Roofing · Crew A</span>
          </span>
          <Pill tone="blue">Scheduled</Pill>
        </div>
      </div>
    </div>
  )
}

export function CustomerFile() {
  const steps = ['Lead', 'Inspection', 'Proposal', 'Signed', 'Scheduled', 'Installed', 'Paid']
  const facts = [['Proposals', '1 · accepted'], ['Agreement', 'Signed'], ['Install', JOB.install], ['Sold', JOB.price]]
  return (
    <div className={s.app}>
      <div className={s.appCard}>
        <p className={s.badges}>
          <span className={s.back}><ChevronLeft size={16} aria-hidden="true" />Customers</span>
          <Pill tone="blue">Scheduled</Pill>
          <b>{JOB.number}</b>
        </p>
        <b className={s.appTitle}>{JOB.name}</b>
        <span className={s.link}>{JOB.street}</span>
        <span>{JOB.phone}</span>
        <ol className={s.steps} aria-label="Progress">
          {steps.map((x, i) => (
            <li key={x} className={i < 5 ? s.stepDone : i === 5 ? s.stepNow : ''}>
              {i < 5 ? <Check size={14} strokeWidth={2.5} aria-hidden="true" /> : null}
              {x}
            </li>
          ))}
        </ol>
        <span className={`${s.gold} ${s.goldWide}`}>Order materials<ChevronRight size={16} aria-hidden="true" /></span>
        <dl className={s.facts}>
          {facts.map(([k, v]) => (
            <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  )
}

export function Schedule() {
  const days = [['Mon', '15'], ['Tue', '16'], ['Wed', '17']]
  return (
    <div className={s.app}>
      <div className={s.appCard}>
        <b className={s.appTitle}>Schedule</b>
        <b>Mar 15 – Mar 21, 2027</b>
        <div className={s.toolbar} aria-hidden="true">
          <span><ChevronLeft size={16} /></span><span>Today</span><span><ChevronRight size={16} /></span>
          <span className={s.gold}>+ Schedule work</span>
        </div>
        <div className={s.grid}>
          <b className={s.colHead}>Crew</b>
          {days.map(([d, n]) => <span key={d} className={`${s.colHead} ${d === 'Wed' ? s.wideOnly : ''}`}>{d} <b>{n}</b></span>)}
          <b>Crew A</b>
          <span />
          <span>
            <span className={s.event}><b>{JOB.name}</b>7:00 AM</span>
          </span>
          <span className={s.wideOnly} />
        </div>
      </div>
    </div>
  )
}

export function RoofMeasure() {
  // The house's roof from above, to scale: 12.9 x 8.9 m eaves, 4 m ridge.
  const corners = [[47, 14], [253, 14], [253, 156], [47, 156]]
  const ends = [[118, 85], [182, 85]]
  return (
    <div className={s.app}>
      <div className={s.appCard}>
        <b className={s.appTitle}>Roof measure</b>
        <span>{JOB.street}</span>
        <svg className={s.plan} viewBox="0 0 300 170" role="img" aria-label="Roof outline with ridge and hips traced">
          <rect width="300" height="170" rx="8" fill="#DCE0CF" />
          <path d="M47 14h206l-71 71h-64z" fill="#8A847A" />
          <path d="M47 156h206l-71-71h-64z" fill="#6B665D" />
          <path d="M47 14l71 71-71 71z" fill="#5A554D" />
          <path d="M253 14l-71 71 71 71z" fill="#787268" />
          <path d="M47 14l71 71-71 71M253 14l-71 71 71 71M118 85h64" fill="none" stroke="#E2BF73" strokeWidth="3" strokeLinejoin="round" />
          {[...corners, ...ends].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="4.5" fill="#fff" stroke="#211F1D" strokeWidth="1.5" />)}
        </svg>
        <dl className={s.measures}>
          <div><dt>Squares</dt><dd>{JOB.squares}</dd></div>
          <div><dt>Ridge</dt><dd>{JOB.ridge}</dd></div>
          <div><dt>Hips</dt><dd>{JOB.hips}</dd></div>
          <div><dt>Pitch</dt><dd>{JOB.pitch}</dd></div>
        </dl>
      </div>
    </div>
  )
}

/** The same job on the same Thursday, as three people see it. */
export function ThreeViews() {
  const Lines = ({ rows }: { rows: string[][] }) => (
    <dl className={s.lines}>
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  )
  return (
    <div className={s.views}>
      <PhoneTabs
        label="Who is looking"
        tabs={[
          {
            name: 'Office',
            panel: (
            <article>
              <h3>The office</h3>
              <p>Money in, money owed and what still has to be ordered.</p>
              <div className={`${s.app} ${s.viewApp}`}>
                <div className={s.appCard}>
                  <b className={s.appH}><CircleDollarSign size={18} aria-hidden="true" /> Money</b>
                  <Lines rows={[['Sold', JOB.price], ['Deposit, Mar 5', JOB.deposit], ['Balance owed', JOB.balance], ['Materials', 'Not ordered']]} />
                  <span className={`${s.gold} ${s.goldWide}`}>Order materials</span>
                </div>
              </div>
            </article>
            ),
          },
          {
            name: 'Crew',
            panel: (
            <article>
              <h3>The crew</h3>
              <p>Their day on a phone: where to go and one tap to start. No prices.</p>
              <div className={`${s.app} ${s.viewApp}`}>
                <div className={s.appCard}>
                  <b className={s.appH}>{JOB.installDay}</b>
                  <b>{JOB.name}</b>
                  <span className={s.link}>{JOB.street}</span>
                  <span>7:00 AM · Roofing · {JOB.squares} squares</span>
                  <div className={s.pair}><span>Directions</span><span>Call</span></div>
                  <span className={`${s.gold} ${s.goldWide}`}>Start job</span>
                </div>
              </div>
            </article>
            ),
          },
          {
            name: 'Owner',
            panel: (
            <article>
              <h3>The owner</h3>
              <p>What the job sold for, what it costs and what is left.</p>
              <div className={`${s.app} ${s.viewApp}`}>
                <div className={s.appCard}>
                  <b className={s.appH}>Job cost, estimated</b>
                  <Lines rows={[['Sold', JOB.price], ['Materials', '$2,350'], ['Labor', '$1,980'], ['Dump and permit', '$420']]} />
                  <p className={s.total}><span>Left before pay and overhead</span><b>$5,100</b></p>
                </div>
              </div>
            </article>
            ),
          },
        ]}
      />
    </div>
  )
}
