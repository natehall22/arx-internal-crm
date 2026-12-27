/** One customer's record, the whole job on it: its steps joined by one gold line. Same sample job as the rest of the page. */
import { balance, money, paidToDate, type Step, type Trade, type TradeId } from './copy'
import s from './front.module.css'

/** A signature, drawn: the sample customer's, not anyone's. */
const Signature = () => (
  <svg className={s.sign} viewBox="0 0 180 44" aria-hidden="true">
    <path d="M6 34C14 8 24 4 22 20S16 40 28 26S40 10 42 24S46 34 56 22c6-7 9-4 8 3s6 7 12-1c5-7 10-9 8 0s5 9 14-1s14-8 9 2s9 7 20-5c6-6 10-4 6 4s8 6 30-8" />
  </svg>
)

/**
 * The picture beside the record is that customer's own job: one property, one house. None for the service trades: the only
 * water heater drawn is another customer's leak.
 */
const PHOTO: Partial<Record<TradeId, string>> = {
  lawn: '/brand/record/lawn.webp',
  cleaning: '/brand/hero/cleaning-full-900x700.webp',
  builder: '/brand/record/builder.webp',
  roofing: '/brand/hero/roofing-full-900x700.webp',
}

/** The usual record: call, quote, yes, work day, paid. */
function usual(t: Trade): Step[] {
  const [column, cards] = t.board[0]
  return [
    { when: 'Mon, Mar 1', title: 'Phone call', said: t.asked, text: `${t.visit} set for Wed, Mar 3` },
    { when: 'Thu, Mar 4', title: `${t.quote} sent`, text: `${t.work}, ${money(t.price)}, with a ${money(t.deposit)} deposit` },
    { when: 'Mon, Mar 8', title: `${t.quote} ${t.signed.toLowerCase()}`, text: `Approved online. ${money(t.deposit)} deposit paid.` },
    { when: 'Tue, Mar 16', title: 'Work day', text: `${column}, ${cards[0][0]}` },
    { when: 'Wed, Mar 17', title: 'Final invoice paid', text: `${money(balance(t))} balance received` },
  ]
}

export default function Record({ t }: { t: Trade }) {
  // a builder's home takes months and is still going up; the other jobs are shown as they end
  const open = !!t.paid
  const steps = t.history ?? usual(t)
  return (
    <article className={s.record} aria-label={`The ${t.customer} job, start to finish`}>
      <header className={s.recordTop}>
        <div>
          <h3>{t.customer}</h3>
          <p>{t.work} · {t.number}</p>
        </div>
        <div className={s.standing}>
          <p className={s.status}>{open ? 'In progress' : 'Paid in full'}</p>
          <p>{open ? 'As of Thursday, Mar 11' : 'Shown finished, Mar 17'}</p>
        </div>
      </header>
      <div className={s.recordBody}>
        <aside className={s.recordSide}>
          {PHOTO[t.id] ? (
            <div className={s.photo}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={PHOTO[t.id]} width={900} height={700} loading="lazy" alt="" />
            </div>
          ) : null}
          <dl>
            <div><dt>Total</dt><dd>{money(t.price)}</dd></div>
            {open ? (
              <>
                <div><dt>Paid to date</dt><dd>{money(paidToDate(t))}</dd></div>
                <div><dt>Balance</dt><dd>{money(balance(t))}</dd></div>
              </>
            ) : (
              <>
                <div><dt>Deposit paid Mar 8</dt><dd>{money(t.deposit)}</dd></div>
                <div><dt>Balance paid Mar 17</dt><dd>{money(balance(t))}</dd></div>
                <div><dt>Owed</dt><dd>$0</dd></div>
              </>
            )}
          </dl>
        </aside>
        <ol className={s.stages}>
          {steps.map((step) => (
            <li key={step.title} data-planned={step.planned ? '' : undefined}>
              <p className={s.when}>{step.when}</p>
              <div>
                <h4>{step.title}</h4>
                {step.said ? <p className={s.note}>“{step.said}”</p> : null}
                {step.signed ? <div className={s.signed}><Signature /><p>{t.customer}</p></div> : null}
                {step.text ? <p>{step.text}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </article>
  )
}
