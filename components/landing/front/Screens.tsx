/**
 * The product itself: photographs of the real Today, My day and job Financials screens with the sample data
 * (app/dev-harness/front-shots, retaken by scripts/front-shots.mjs). Set as one composition.
 */
import type { Trade } from './copy'
import s from './front.module.css'

const src = (name: string, t: Trade) => `/brand/screens/${name}-${t.id}.webp`

export default function Screens({ t }: { t: Trade }) {
  const worker = t.worker === 'tech' ? 'tech' : 'crew'
  return (
    <div className={s.screens}>
      <figure className={s.browser}>
        <div className={s.chrome} aria-hidden="true"><i /><i /><i /></div>
        <picture>
          <source media="(max-width: 759px)" srcSet={src('office-phone', t)} width={360} height={600} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src('office', t)} width={920} height={640} loading="lazy" alt={`The office's Today screen: ${t.customer} needs a date, an overdue invoice, and today's schedule`} />
        </picture>
        <figcaption><b>The office</b> Who needs what today.</figcaption>
      </figure>
      <figure className={s.handset}>
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src('crew', t)} width={360} height={780} loading="lazy" alt={`The ${worker}'s day on a phone: the next stop with directions and one button to finish. No prices.`} />
        </div>
        <figcaption><b>The {t.worker}</b> The day on a phone. No prices.</figcaption>
      </figure>
      <figure className={s.costCard}>
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src('owner', t)} width={394} height={t.id === 'roofing' ? 243 : 219} loading="lazy" alt={`The owner's job financials: ${t.customer}, contract, costs, estimated profit and margin`} />
        </div>
        <figcaption><b>The owner</b> What each job leaves you.</figcaption>
      </figure>
    </div>
  )
}
