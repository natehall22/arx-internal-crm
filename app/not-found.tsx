import { isPlatformFence } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import PlatformSignOut from '@/components/support/PlatformSignOut'

export default async function NotFound() {
  // On the platform address (hq) a 404 also offers the way out (and back to the staff screen); everywhere else unchanged.
  const platform = isPlatformFence(await getRequestHostFence().catch(() => null))
  return (
    <div>
      <h2>Not Found</h2>
      <p>The page you are looking for does not exist.</p>
      {platform ? (
        <p style={{ display: 'flex', gap: 12, marginTop: 16 }}>
          <a href="/support" className="inline-flex min-h-[44px] items-center rounded-ui bg-[#2c2c2a] px-4 text-[16px] font-semibold text-white">
            Back to Support
          </a>
          <PlatformSignOut />
        </p>
      ) : null}
    </div>
  );
}
