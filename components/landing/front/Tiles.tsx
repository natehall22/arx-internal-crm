/**
 * Small pieces of real screens, drawn in HTML/CSS with made-up sample records (never a real customer).
 * Words and statuses follow the product (Today "Needs you", the customer file steps, lib/color-code.ts labels).
 */
import s from './front.module.css'

type Dot = 'gold' | 'blue' | 'green' | 'amber' | 'red'
export function Status({ tone, children }: { tone: Dot; children: React.ReactNode }) {
  return (
    <span className={s.status}>
      <i className={`${s.dot} ${s[tone]}`} aria-hidden="true" />
      {children}
    </span>
  )
}

function Screen({ title, aside, children, className = '' }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`${s.screen} ${className}`}>
      <div className={s.screenHead}>
        <b>{title}</b>
        {aside ? <span>{aside}</span> : null}
      </div>
      {children}
    </div>
  )
}

export function TodayScreen({ className }: { className?: string }) {
  const rows: [Dot, string, string, string][] = [
    ['red', 'Pat Sample: invoice overdue', '$2,400 · 12 days', 'Open invoice'],
    ['amber', 'Dana Example: needs a date', 'Signed Tuesday', 'Schedule'],
    ['gold', 'Lee Demo: quote not answered', 'Sent 3 days ago', 'Follow up'],
  ]
  return (
    <Screen className={className} title="Good morning, Alex" aside="Today">
      <p className={s.kicker}>Needs you</p>
      <ul className={s.rows}>
        {rows.map(([tone, what, when, act]) => (
          <li key={what}>
            <i className={`${s.dot} ${s[tone]}`} aria-hidden="true" />
            <span className={s.grow}>
              <b>{what}</b>
              <small>{when}</small>
            </span>
            <span className={s.act}>{act}</span>
          </li>
        ))}
      </ul>
      <p className={s.kicker}>Today’s crews</p>
      <ul className={s.rows}>
        <li>
          <b className={s.time}>8:00</b>
          <span className={s.grow}><b>12 Example Lane</b><small>Crew A</small></span>
          <Status tone="green">In progress</Status>
        </li>
        <li>
          <b className={s.time}>1:30</b>
          <span className={s.grow}><b>40 Sample Court</b><small>Crew B</small></span>
          <Status tone="blue">Scheduled</Status>
        </li>
      </ul>
    </Screen>
  )
}

export function CustomerFile() {
  const steps = ['Lead', 'Inspection', 'Proposal', 'Signed', 'Install', 'Paid']
  return (
    <Screen title="Dana Example" aside="Customer file">
      <p className={s.sub}>40 Sample Court · (555) 010-0142</p>
      <div className={s.tabs} aria-hidden="true">
        <b>Overview</b><span>Sales</span><span>Job</span><span>Money</span><span>Files</span><span>Notes</span>
      </div>
      <div className={s.steps} aria-hidden="true">
        {steps.map((x, i) => <i key={x} className={i < 4 ? s.stepDone : i === 4 ? s.stepNow : ''} />)}
      </div>
      <p className={s.stepLine}>Step 4 of 6: Signed. <b>Next: Install</b></p>
      <div className={s.next}>Schedule the install</div>
      <ul className={s.facts}>
        <li><span>Contract</span><b>$14,200</b></li>
        <li><span>Deposit received</span><b>$4,000</b></li>
        <li><span>Photos and documents</span><b>18</b></li>
      </ul>
    </Screen>
  )
}

export function Schedule() {
  const days = [
    { d: 'Mon 4', cards: [['Pat Sample', 'Crew A', 'blue']] },
    { d: 'Tue 5', cards: [['Dana Example', 'Crew A', 'gold'], ['Lee Demo', 'Crew B', 'green']] },
    { d: 'Wed 6', cards: [['Robin Test', 'Crew B', 'blue']] },
  ] as const
  return (
    <Screen title="Schedule" aside="This week">
      <div className={s.week}>
        {days.map((day) => (
          <div key={day.d}>
            <p>{day.d}</p>
            {day.cards.map(([who, crew, tone]) => (
              <div key={who} className={`${s.block} ${s[`${tone}Edge`]}`}>
                <b>{who}</b>
                <small>{crew}</small>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className={s.waiting}>
        <span><b>2 jobs</b> need a date</span>
        <Status tone="amber">Needs booking</Status>
      </div>
    </Screen>
  )
}

export function RoofMeasure() {
  return (
    <Screen title="Roof measure" aside="12 Example Lane">
      <svg className={s.plan} viewBox="0 0 300 150" role="img" aria-label="Roof outline with ridge and hips traced">
        <rect width="300" height="150" rx="6" fill="#DCE0CF" />
        <path d="M45 28h210l-47 47H92z" fill="#8A847A" />
        <path d="M45 122h210l-47-47H92z" fill="#6B665D" />
        <path d="M45 28 92 75 45 122z" fill="#5A554D" />
        <path d="M255 28 208 75l47 47z" fill="#787268" />
        <path d="M58 40h184M70 52h160M82 64h136M82 86h136M70 98h160M58 110h184" stroke="#fff" strokeOpacity=".16" />
        <path d="M45 28 92 75H208L255 28M45 122 92 75M255 122 208 75M92 75h116" fill="none" stroke="#E2BF73" strokeWidth="3" strokeLinejoin="round" />
        {[[45, 28], [255, 28], [255, 122], [45, 122], [92, 75], [208, 75]].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="4.5" fill="#F6F1E7" stroke="#211F1D" strokeWidth="1.5" />)}
      </svg>
      <dl className={s.measures}>
        <div><dt>Squares</dt><dd>24.6</dd></div>
        <div><dt>Ridge</dt><dd>38 ft</dd></div>
        <div><dt>Hips</dt><dd>84 ft</dd></div>
        <div><dt>Pitch</dt><dd>6/12</dd></div>
      </dl>
    </Screen>
  )
}

function Tile({ label, big, note, tone, bars }: { label: string; big: string; note?: string; tone?: Dot; bars?: number[] }) {
  return (
    <div className={s.tile}>
      <p>{label}</p>
      <b>{big}</b>
      {bars ? (
        <span className={s.bars} aria-hidden="true">
          {bars.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}
        </span>
      ) : null}
      {note ? tone ? <Status tone={tone}>{note}</Status> : <small>{note}</small> : null}
    </div>
  )
}

export function TileWall() {
  return (
    <div className={s.wall}>
      <Tile label="Dashboard · Sold this month" big="$86,400" bars={[34, 52, 44, 68, 60, 88]} />
      <Tile label="Jobs" big="Lee Demo" note="Ordering materials" tone="blue" />
      <Tile label="Quote" big="$9,850" note="Signed" tone="gold" />
      <Tile label="Billing" big="$2,400" note="Overdue" tone="red" />
      <Tile label="Lead" big="Robin Test" note="Call back Friday" />
      <Tile label="Visit" big="Mon 9:00" note="Needs booking" tone="amber" />
      <Tile label="Crew page" big="4 of 4" note="Photos in" tone="green" />
      <Tile label="Job cost" big="$6,120" note="Materials, labor, subs" />
      <Tile label="Commission" big="$710" note="Waiting for approval" />
      <Tile label="Reminder" big="3:00 pm" note="Call Pat Sample" />
      <Tile label="Developments" big="Lot 7" note="In progress" tone="green" />
    </div>
  )
}
