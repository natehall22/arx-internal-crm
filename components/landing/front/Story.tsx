/** One job from first call to final invoice: five pieces of paper on a gold line. Same sample job as the rest of the page. */
import type { CSSProperties, ReactNode } from 'react'
import { balance, money, type Trade } from './copy'
import Scene from './Scene'
import s from './front.module.css'

const Piece = ({ i, when, title, children }: { i: number; when: string; title: string; children: ReactNode }) => (
  <li className={s.paper} style={{ '--i': i } as CSSProperties}>
    <p className={s.when}>{when}</p>
    <h3>{title}</h3>
    {children}
  </li>
)

/** A signature, drawn: the sample customer's, not anyone's. */
const Signature = () => (
  <svg className={s.sign} viewBox="0 0 180 44" aria-hidden="true">
    <path d="M6 34C14 8 24 4 22 20S16 40 28 26S40 10 42 24S46 34 56 22c6-7 9-4 8 3s6 7 12-1c5-7 10-9 8 0s5 9 14-1s14-8 9 2s9 7 20-5c6-6 10-4 6 4s8 6 30-8" />
  </svg>
)

export default function Story({ t }: { t: Trade }) {
  return (
    <div className={s.story}>
      <span className={s.thread} aria-hidden="true" />
      <ol aria-label={`The ${t.customer} job, start to finish`}>
        <Piece i={0} when="Mon, Mar 1" title="Phone call">
          <p>{t.customer} called.</p>
          <p className={s.note}>“{t.asked}”</p>
          <p className={s.foot}><b>Next</b> {t.visit}, Wed, Mar 3</p>
        </Piece>
        <Piece i={1} when="Thu, Mar 4" title={`${t.quote} sent`}>
          <div className={s.photo}><Scene id={t.id} /></div>
          <p className={s.row}><span>{t.work}</span><b>{money(t.price)}</b></p>
          <p className={s.row}><span>Deposit</span><b>{money(t.deposit)}</b></p>
        </Piece>
        <Piece i={2} when="Mon, Mar 8" title={`${t.quote} ${t.signed.toLowerCase()}`}>
          <p className={s.big}>{money(t.price)}</p>
          <Signature />
          <p className={s.signedBy}>{t.customer}</p>
          <p className={s.foot}><i className={s.good} aria-hidden="true" />Deposit {money(t.deposit)} paid</p>
        </Piece>
        <Piece i={3} when="Tue, Mar 16" title={`${t.board[0][0]} day`}>
          {t.board[0][1].map(([time, who, what], j) => (
            <p key={who} className={j === 0 ? `${s.slot} ${s.mine}` : s.slot}><span>{time}</span><b>{who}</b><span>{what}</span></p>
          ))}
        </Piece>
        <Piece i={4} when="Wed, Mar 17" title="Final invoice">
          <p className={s.row}><span>{t.work}</span><b>{money(t.price)}</b></p>
          <p className={s.row}><span>Deposit paid</span><b>−{money(t.deposit)}</b></p>
          <p className={s.row}><span>Balance paid</span><b>{money(balance(t))}</b></p>
          <p className={s.paid}>Paid</p>
        </Piece>
      </ol>
    </div>
  )
}
