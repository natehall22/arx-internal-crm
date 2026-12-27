/**
 * The product itself: photographs of the real Today, My day and job Financials screens with the sample data, in the look a new
 * company gets (app/dev-harness/front-shots, retaken by scripts/front-shots.mjs). Each label sits beside its own screen.
 */
import type { ReactNode } from 'react'
import type { Trade } from './copy'
import s from './front.module.css'

const src = (name: string, t: Trade) => `/brand/screens/${name}-${t.id}.webp`

const Person = ({ title, line, className, children }: { title: string; line: string; className: string; children: ReactNode }) => (
  <figure className={className} data-rise="">
    <figcaption><b>{title}</b> {line}</figcaption>
    {children}
  </figure>
)

export default function Screens({ t }: { t: Trade }) {
  const worker = t.worker === 'tech' ? 'tech' : 'crew'
  return (
    <div className={s.screens}>
      <Person className={s.browser} title="The office" line="Who needs what today: the overdue invoice, the quote waiting, the job with no date.">
        <div>
          <div className={s.chrome} aria-hidden="true"><i /><i /><i /></div>
          <picture>
            <source media="(max-width: 759px)" srcSet={src('office-phone', t)} width={360} height={700} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src('office', t)} width={920} height={820} loading="lazy" alt={`The office's Today screen: ${t.customer} needs a date, an overdue invoice, and today's schedule`} />
          </picture>
        </div>
      </Person>
      <Person className={s.handset} title={`The ${t.worker}`} line="The next stop on a phone, with directions and one button to finish.">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src('crew', t)} width={360} height={780} loading="lazy" alt={`The ${worker}'s day on a phone: the next stop with directions and one button to finish.`} />
        </div>
      </Person>
      <Person className={s.costCard} title="The owner" line="What each job leaves you: the contract, the costs, the estimated profit and margin.">
        <div>
          <picture>
            <source media="(max-width: 759px)" srcSet={src('owner-phone', t)} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src('owner', t)} width={394} height={t.id === 'roofing' ? 219 : 195} loading="lazy" alt={`The owner's job financials: ${t.customer}, contract, costs, estimated profit and margin`} />
          </picture>
        </div>
      </Person>
    </div>
  )
}
