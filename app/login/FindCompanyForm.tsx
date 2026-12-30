import { authButtonClass, authInputClass, authLabelClass, authNoticeClass } from '@/components/AuthShell'

/** Why /api/auth/find-company sent the person back. The address bar carries only the code; the words are always ours. */
const PROBLEMS = {
  blank: "Enter your company's address.",
  unknown: "We couldn't find that company address. Check the spelling.",
  unavailable: "We couldn't check that address right now. Please try again in a minute.",
  slow: 'Too many tries. Please wait a few minutes and try again.',
} as const
export type FindCompanyProblem = keyof typeof PROBLEMS

/** Sign in at the bare product address: which company? A plain form, so it works before (or without) JavaScript. */
export default function FindCompanyForm({
  baseDomain,
  nextPath,
  problem,
  address,
}: {
  baseDomain: string
  nextPath: string
  /** Both straight from the address bar: anything that is not one of our codes, or not text, is ignored. */
  problem?: unknown
  address?: unknown
}) {
  const message = typeof problem === 'string' && Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem as FindCompanyProblem] : null
  return (
    <form method="POST" action="/api/auth/find-company" className="space-y-5">
      {message ? (
        <div id="address-problem" role="alert" className={authNoticeClass.error}>
          {message}
        </div>
      ) : null}
      <input type="hidden" name="next" value={nextPath} />
      <div>
        <label htmlFor="address" className={authLabelClass}>
          Your company&apos;s address
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="address"
            name="address"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            defaultValue={typeof address === 'string' ? address : ''}
            aria-describedby={`${message ? 'address-problem ' : ''}address-ending address-help`}
            aria-invalid={message ? true : undefined}
            className={`${authInputClass} min-w-0 flex-1 text-base`}
          />
          <span id="address-ending" className="mt-2 max-w-[55%] shrink-0 break-all text-sm text-[#F6F1E7]">
            .{baseDomain}
          </span>
        </div>
        <p id="address-help" className="mt-2 text-sm text-[#DDD6C8]">
          It&apos;s the first part of the web address your team uses. Ask your administrator if you don&apos;t have it.
        </p>
      </div>
      <button type="submit" className={authButtonClass}>
        Continue
      </button>
    </form>
  )
}
