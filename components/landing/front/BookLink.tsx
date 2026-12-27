'use client'

/** The page's one main button. It takes the trade picked along to the form. `mark` = the page watches it (PhoneBar). */
import Link from 'next/link'
import { useCheckedTrade } from './useCheckedTrade'

export default function BookLink({ className, mark = true }: { className: string; mark?: boolean }) {
  const trade = useCheckedTrade()
  return (
    <Link href={trade ? `/trial?trade=${trade}` : '/trial'} className={className} {...(mark ? { 'data-book': true } : {})}>
      Book a walkthrough
    </Link>
  )
}
