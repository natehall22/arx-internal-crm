/**
 * The ONE look for the pages homeowners see (quote, signing, portal, pay): big dark text, one button color, the company's own
 * logo or name. Light only; no product name and no staff chrome.
 */
import * as React from 'react'

import CompanyMark from '@/components/CompanyMark'
import { customerPageVars } from '@/lib/company-look'
import { EMPTY } from '@/lib/format'

/** A company contact detail to show, or '' when the company has none (a blank phone arrives as a dash). */
export const given = (v: string | null | undefined): string => (v && v !== EMPTY ? v : '')

/** The one action on a screen: the company's button color (customerPageVars on the page root), else near-black. */
export const CUSTOMER_PRIMARY = 'min-h-[52px] rounded-lg bg-[var(--cust-btn,#211f1d)] px-5 text-lg font-semibold text-[color:var(--cust-btn-text,#fff)] hover:brightness-110 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
export const CUSTOMER_SECONDARY = 'min-h-[48px] rounded-lg border border-[#a8a69f] bg-white px-4 text-base font-semibold text-ink hover:bg-inset disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-200 disabled:text-ink'
/** A lesser action: ink words, underlined, still a full-height tap target. */
export const CUSTOMER_LINK = 'inline-flex min-h-[44px] items-center gap-1 text-base font-semibold text-[#211F1D] underline underline-offset-4'

export type CustomerFace = { name: string; logoHref?: string | null; color?: string | null }

/** A whole-page message (link ended, already signed, ...) under the company's own logo or name. */
export function CustomerNotice({ title, company, children }: { title: string; company?: CustomerFace; children?: React.ReactNode }) {
  return (
    <div style={customerPageVars(company?.color)} className="flex min-h-screen flex-col items-center justify-center bg-[#f7f6f2] p-4 text-ink">
      {company ? <div className="mb-4 flex max-w-md justify-center"><CompanyMark name={company.name} logoHref={company.logoHref} /></div> : null}
      <div className="w-full max-w-md rounded-2xl border border-surface-line bg-white p-6 text-center shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  )
}

/** "2 of 5 done" with a bar: what is left before the Sign button will go through. */
export function SignProgress({ done, total }: { done: number; total: number }) {
  return (
    <div className="mb-2 flex items-center gap-3" aria-live="polite">
      <div aria-hidden className="h-2 flex-1 rounded-full bg-gray-200">
        <div className="h-2 rounded-full bg-[var(--cust-btn,#211f1d)]" style={{ width: `${total ? (done / total) * 100 : 100}%` }} />
      </div>
      <p className="shrink-0 text-base">{done} of {total} done</p>
    </div>
  )
}
