'use client'

import Link from 'next/link'

import ContactActions from '@/components/customer/ContactActions'
import LinkCustomerButton from '@/components/customers/LinkCustomerButton'
import { formatPhone } from '@/lib/format'

export default function JobCustomerRow({
  jobId,
  dealId,
  customer,
  barCallsOnPhone = false,
  inCustomerFile = false,
}: {
  /** Already on the customer: no "View customer" link. */
  inCustomerFile?: boolean
  jobId: string
  /** The job's deal — where a logged call/text/email is recorded. */
  dealId: string | null
  customer: { id: string; name: string; phone: string | null; email: string | null } | null
  barCallsOnPhone?: boolean
}) {
  if (!customer) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-ui-base text-ink">No customer linked</p>
        <LinkCustomerButton sourceType="job" sourceId={jobId} />
      </div>
    )
  }
  // Inside the header card, under the name. With the phone bar showing (`barCallsOnPhone`), Call and Text are down there, not twice.
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="job-customer-row">
      {customer.phone && <p className="text-ui-base tabular-nums text-ink">{formatPhone(customer.phone)}</p>}
      <div className={barCallsOnPhone ? 'max-md:[&_[aria-label^=Call]]:hidden max-md:[&_[aria-label^=Text]]:hidden' : undefined}>
        <ContactActions iconOnly dealId={dealId} phone={customer.phone} email={customer.email} surface="job" />
      </div>
      {inCustomerFile ? null : (
        <Link href={`/customers/${customer.id}`} className="inline-flex min-h-tap items-center px-1 text-ui-sm font-medium text-ink underline underline-offset-2">
          View customer
        </Link>
      )}
    </div>
  )
}
