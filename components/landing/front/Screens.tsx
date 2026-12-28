/**
 * The product itself: photographs of the real screens with the sample data, in the look a new company gets (pictures.ts).
 * Each label sits beside its own screen. The owner's card is still the older job Financials picture (public/brand/screens).
 */
import type { StaticImageData } from 'next/image'
import type { ReactNode } from 'react'
import type { Trade } from './copy'
import { SCREENS } from './pictures'
import s from './front.module.css'

const old = (name: string, t: Trade) => `/brand/screens/${name}-${t.id}.webp`

/** A screen photographed twice, for a computer and for a phone, each at the size it is read. Taken at double size. */
const Screen = ({ wide, phone, alt }: { wide: StaticImageData; phone: StaticImageData; alt: string }) => (
  <div className={s.window}>
    <div className={s.chrome} aria-hidden="true"><i /><i /><i /></div>
    <picture>
      <source media="(max-width: 759px)" srcSet={phone.src} width={phone.width / 2} height={phone.height / 2} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={wide.src} width={wide.width / 2} height={wide.height / 2} loading="lazy" alt={alt} />
    </picture>
  </div>
)

const Phone = ({ shot, alt }: { shot: StaticImageData; alt: string }) => (
  <div className={s.phone}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={shot.src} width={shot.width / 2} height={shot.height / 2} loading="lazy" alt={alt} />
  </div>
)

const Person = ({ title, line, className, children }: { title: string; line: string; className?: string; children: ReactNode }) => (
  <figure className={className} data-rise="">
    <figcaption><b>{title}</b> {line}</figcaption>
    {children}
  </figure>
)

export const Schedule = ({ t }: { t: Trade }) => (
  <Screen wide={SCREENS.schedule[t.id]} phone={SCREENS.schedulePhone[t.id]} alt={`The Schedule for Tuesday, Mar 16: a column for each ${t.column ?? t.worker} with its hours, ${t.customer} booked first, and one job still not assigned`} />
)

export default function Screens({ t }: { t: Trade }) {
  const worker = t.worker === 'tech' ? 'tech' : 'crew'
  return (
    <div className={s.screens}>
      <Person className={s.browser} title="The office" line="Who needs what today: the overdue invoice, the quote waiting, the job with no date.">
        <Screen wide={SCREENS.office[t.id]} phone={SCREENS.officePhone[t.id]} alt={`The office's Today screen: ${t.customer} needs a date, an overdue invoice, and today's schedule`} />
      </Person>
      <div className={s.pair} role="group" aria-label={`The ${worker}'s phone and the customer's phone`} tabIndex={0}>
        <Person title={`The ${worker}`} line="The next stop, with directions and one button to finish.">
          <Phone shot={SCREENS.crew[t.id]} alt={`The ${worker}'s day on a phone: the next stop with directions and one button to finish`} />
        </Person>
        <Person title="The customer" line={`The ${t.quote.toLowerCase()} opens from a link. They approve it there.`}>
          <Phone shot={SCREENS.quote[t.id]} alt={`${t.customer}'s ${t.quote.toLowerCase()} on a phone: what is included, the total and an Approve button`} />
        </Person>
      </div>
      <Person className={s.costCard} title="The owner" line="What each job leaves you: the contract, the costs, the estimated profit and margin.">
        <div>
          <picture>
            <source media="(max-width: 759px)" srcSet={old('owner-phone', t)} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={old('owner', t)} width={394} height={t.id === 'roofing' ? 219 : 195} loading="lazy" alt={`The owner's job financials: ${t.customer}, contract, costs, estimated profit and margin`} />
          </picture>
        </div>
      </Person>
    </div>
  )
}
