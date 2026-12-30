/** Sign-in at the bare product address, for the phone tests (they run with company addresses off). Dev harness only (404 live). */
import FindCompanyForm from '@/app/login/FindCompanyForm'
import AuthShell from '@/components/AuthShell'

export default function Harness({ searchParams }: { searchParams?: { problem?: string; address?: string } }) {
  return (
    <AuthShell title="Sign in" company={{ name: null, logoSrc: null, product: true }}>
      <FindCompanyForm baseDomain="crmproduct.test" nextPath="/customers" problem={searchParams?.problem} address={searchParams?.address} />
    </AuthShell>
  )
}
