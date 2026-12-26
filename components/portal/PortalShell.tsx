import * as React from 'react'

import CompanyMark from '@/components/CompanyMark'
import { customerPageVars } from '@/lib/company-look'
import { CUSTOMER_LINK, given } from '@/components/customer/ui'

export type PortalCompany = { name: string; phone: string; email: string; logoHref: string | null; color?: string }

/** The company's own header (the logo, or the name when there is no logo) on every portal screen. Never the product name. Text is dark on white for sun and age. */
export default function PortalShell({ company, children, wide = false, signOut = false, columns = false }: { company: PortalCompany; children: React.ReactNode; wide?: boolean; signOut?: boolean; columns?: boolean }) {
  const contact = [given(company.phone), company.email].filter(Boolean).join(' · ')
  return (
    <main style={customerPageVars(company.color)} className="min-h-[100dvh] bg-[#f7f6f2] px-3 py-5 text-[#2c2c2a]">
      <div className={`mx-auto ${columns ? 'max-w-2xl lg:max-w-5xl' : wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <header className="mb-4 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <CompanyMark name={company.name} logoHref={company.logoHref} />
          </div>
          {signOut ? (
            <form method="post" action="/api/portal/logout">
              <button type="submit" className={`${CUSTOMER_LINK} px-2`}>
                Sign out
              </button>
            </form>
          ) : null}
        </header>
        {children}
        {contact ? <p className="mt-6 text-center text-base">Questions? {contact}</p> : null}
      </div>
    </main>
  )
}

export function Panel({ title, children, id }: { title?: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="mb-4 break-inside-avoid rounded-2xl border border-[#e5e3dc] bg-white p-4 shadow-sm">
      {title ? <h2 className="mb-3 text-xl font-semibold">{title}</h2> : null}
      {children}
    </section>
  )
}
