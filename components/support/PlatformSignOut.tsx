/**
 * Sign out on the platform address (hq): a plain link to the existing sign-out (GET /api/auth/logout ends the session and goes to
 * this address's /login). Dark text on white, 44px tap target. Used by /support and hq's not-found pages.
 */
export const PLATFORM_SIGN_OUT_HREF = '/api/auth/logout'

export default function PlatformSignOut() {
  return (
    <a
      href={PLATFORM_SIGN_OUT_HREF}
      className="inline-flex min-h-[44px] items-center rounded-ui border border-[#2c2c2a] bg-white px-4 text-[16px] font-semibold text-[#2c2c2a] hover:bg-[#f3f2ef]"
    >
      Sign out
    </a>
  )
}
