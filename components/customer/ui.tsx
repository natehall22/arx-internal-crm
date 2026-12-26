/**
 * The ONE look for the pages homeowners see (quote, signing, portal, pay): big dark text, one button color, the company's own
 * logo or name. Light only; no product name and no staff chrome.
 */
import * as React from 'react'

import CompanyMark from '@/components/CompanyMark'
import { customerPageVars } from '@/lib/company-look'
import { EMPTY, telHref } from '@/lib/format'

/** A company contact detail to show, or '' when the company has none (a blank phone arrives as a dash). */
export const given = (v: string | null | undefined): string => (v && v !== EMPTY ? v : '')

/** The one action on a screen: the company's button color (customerPageVars on the page root), else near-black. */
export const CUSTOMER_PRIMARY = 'min-h-[52px] rounded-lg bg-[var(--cust-btn,#211f1d)] px-5 text-lg font-semibold text-[color:var(--cust-btn-text,#fff)] disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400'
export const CUSTOMER_SECONDARY = 'min-h-[48px] rounded-lg border border-[#a8a69f] bg-white px-4 text-base font-semibold text-ink hover:bg-inset disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-gray-200 disabled:text-ink'
/** A lesser action: ink words, underlined, still a full-height tap target. */
export const CUSTOMER_LINK = 'inline-flex min-h-[44px] items-center gap-1 text-base font-semibold text-[#211F1D] underline underline-offset-4'

export type CustomerFace = { name: string; logoHref?: string | null; color?: string | null; phone?: string | null; email?: string | null }

/** "Questions?" with the company's phone and email, each a full tap target. Nothing when the company has neither. */
export function CustomerContact({ phone, email, className = '' }: { phone?: string | null; email?: string | null; className?: string }) {
  const p = given(phone)
  const e = given(email)
  if (!p && !e) return null
  const tel = telHref(p)
  return (
    <div data-testid="customer-contact" className={`flex flex-wrap items-center justify-center gap-x-4 text-base text-ink ${className}`.trim()}>
      <span>Questions?</span>
      {tel ? <a href={tel} className={CUSTOMER_LINK}>{p}</a> : p ? <span>{p}</span> : null}
      {e ? <a href={`mailto:${e}`} className={`${CUSTOMER_LINK} break-all`}>{e}</a> : null}
    </div>
  )
}

/** A whole-page message (link ended, already signed, ...) under the company's own logo or name. */
export function CustomerNotice({ title, company, children }: { title: string; company?: CustomerFace; children?: React.ReactNode }) {
  return (
    <div style={customerPageVars(company?.color)} className="flex min-h-screen flex-col items-center justify-center bg-[#f7f6f2] p-4 text-ink">
      {company ? <div className="mb-4 flex max-w-md justify-center"><CompanyMark name={company.name} logoHref={company.logoHref} /></div> : null}
      <div className="w-full max-w-md rounded-2xl border border-surface-line bg-white p-6 text-center shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold">{title}</h1>
        {children}
      </div>
      <CustomerContact phone={company?.phone} email={company?.email} className="mt-4 max-w-md" />
    </div>
  )
}
