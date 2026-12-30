import { authButtonClass, authInputClass, authLabelClass, authNoticeClass } from '@/components/AuthShell'

/** Why /api/auth/find-company sent the person back. The address bar carries only the code; the words are always ours. */
const PROBLEMS = {
  blank: "Enter your company's web address.",
  unknown: "We couldn't find that company web address. Check the spelling, or type the exact web address your team uses.",
  unavailable: "We couldn't check that web address right now. Please try again in a minute.",
  slow: 'Too many tries. Please wait a few minutes and try again.',
} as const
export type FindCompanyProblem = keyof typeof PROBLEMS

/** Sign in at the bare product address: which company? A plain form, so it works before (or without) JavaScript. */
export default function FindCompanyForm({
  baseDomain,
  nextPath,
  problem,
  company,
}: {
  baseDomain: string
  nextPath: string
  /** Both straight from the address bar: anything that is not one of our codes, or not text, is ignored. */
  problem?: unknown
  company?: unknown
}) {
  const message = typeof problem === 'string' && Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem as FindCompanyProblem] : null
  return (
    <form method="POST" action="/api/auth/find-company" className="space-y-5">
      {message ? (
        <div id="company-problem" role="alert" className={authNoticeClass.error}>
          {message}
        </div>
      ) : null}
      <input type="hidden" name="next" value={nextPath} />
      <div>
        <label htmlFor="company" className={authLabelClass}>
          Your company&apos;s web address
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="company"
            name="company"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            autoFocus={message !== null}
            defaultValue={typeof company === 'string' ? company : ''}
            aria-describedby={`${message ? 'company-problem ' : ''}company-ending company-help`}
            aria-invalid={message ? true : undefined}
            className={`${authInputClass} min-w-0 flex-1 text-base`}
          />
          <span id="company-ending" className="mt-2 max-w-[55%] shrink-0 break-all text-sm text-[#F6F1E7]">
            .{baseDomain}
          </span>
        </div>
        <p id="company-help" className="mt-2 text-sm text-[#DDD6C8]">
          It&apos;s the first part of the web address your team uses to sign in. Ask your administrator if you don&apos;t have it.
        </p>
      </div>
      <button type="submit" className={authButtonClass}>
        Continue
      </button>
    </form>
  )
}
