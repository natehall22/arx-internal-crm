/** One customer's record, the whole job on it: five stages joined by one gold line. Same sample job as the rest of the page. */
import type { ReactNode } from 'react'
import { balance, money, type Trade } from './copy'
import Scene from './Scene'
import s from './front.module.css'

const Stage = ({ when, title, children }: { when: string; title: string; children: ReactNode }) => (
  <li>
    <p className={s.when}>{when}</p>
    <div>
      <h4>{title}</h4>
      {children}
    </div>
  </li>
)

/** A signature, drawn: the sample customer's, not anyone's. */
const Signature = () => (
  <svg className={s.sign} viewBox="0 0 180 44" aria-hidden="true">
    <path d="M6 34C14 8 24 4 22 20S16 40 28 26S40 10 42 24S46 34 56 22c6-7 9-4 8 3s6 7 12-1c5-7 10-9 8 0s5 9 14-1s14-8 9 2s9 7 20-5c6-6 10-4 6 4s8 6 30-8" />
  </svg>
)

export default function Record({ t }: { t: Trade }) {
  const [column, cards] = t.board[0]
  const [time] = cards[0]
  return (
    <article className={s.record} aria-label={`The ${t.customer} job, start to finish`}>
      <header className={s.recordTop}>
        <div>
          <h3>{t.customer}</h3>
          <p>{t.work} · {t.number}</p>
        </div>
        <p className={s.status}>Paid in full</p>
      </header>
      <div className={s.recordBody}>
        <aside className={s.recordSide}>
          <div className={s.photo}><Scene id={t.id} /></div>
          <dl>
            <div><dt>Total</dt><dd>{money(t.price)}</dd></div>
            <div><dt>Deposit paid Mar 8</dt><dd>{money(t.deposit)}</dd></div>
            <div><dt>Balance paid Mar 17</dt><dd>{money(balance(t))}</dd></div>
            <div><dt>Owed</dt><dd>$0</dd></div>
          </dl>
        </aside>
        <ol className={s.stages}>
          <Stage when="Mon, Mar 1" title="Phone call">
            <p className={s.note}>“{t.asked}”</p>
            <p>{t.visit} set for Wed, Mar 3</p>
          </Stage>
          <Stage when="Thu, Mar 4" title={`${t.quote} sent`}>
            <p>{t.work}, {money(t.price)}, with a {money(t.deposit)} deposit</p>
          </Stage>
          <Stage when="Mon, Mar 8" title={`${t.quote} ${t.signed.toLowerCase()}`}>
            <div className={s.signed}><Signature /><p>{t.customer}</p></div>
          </Stage>
          <Stage when="Tue, Mar 16" title="Work day">
            <p>{column}, {time}</p>
          </Stage>
          <Stage when="Wed, Mar 17" title="Final invoice paid">
            <p>{money(balance(t))} balance received</p>
          </Stage>
        </ol>
      </div>
    </article>
  )
}
