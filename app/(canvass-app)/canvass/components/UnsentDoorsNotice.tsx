'use client'

/**
 * Doors waiting on this phone that this login can't send: knocked under another login (kept for them, never opened here), or
 * saved with no name on them (asked, never guessed). Counts and times only: names and addresses may be another company's.
 */
import { useState } from 'react'

const doors = (n: number) => `${n} unsent door${n === 1 ? '' : 's'}`

/** "Dec 24, 3:10 PM", in the phone's own time (when the person was out knocking). */
function when(iso: string): string | null {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function knockedWhen(list: Array<{ created_at: string }>): string {
  const sorted = list.map((d) => d.created_at).sort()
  const first = when(sorted[0] ?? '')
  const last = when(sorted[sorted.length - 1] ?? '')
  if (!first || !last) return ''
  return first === last ? ` Knocked ${first}.` : ` Knocked ${first} to ${last}.`
}

export default function UnsentDoorsNotice({
  others,
  unclaimed,
  viewerName,
  signedInAsOther,
  onClaim,
}: {
  others: number
  unclaimed: Array<{ created_at: string }>
  viewerName: string | null
  signedInAsOther: boolean
  onClaim: () => void
}) {
  const [notMine, setNotMine] = useState(false)
  const ask = unclaimed.length > 0 && !notMine
  if (others === 0 && !ask && !signedInAsOther) return null

  const button = 'min-h-[48px] flex-1 rounded-lg border-2 px-3 text-base font-semibold'
  return (
    <section role="status" className="space-y-3 border-b-2 border-amber-500 bg-white px-4 py-3 text-base text-gray-900">
      {signedInAsOther && (
        <div>
          <p>Someone else signed in on this phone. Your doors are saved here and send when you sign in again.</p>
          <button type="button" onClick={() => window.location.reload()} className={`${button} mt-2 w-full border-gray-900 bg-white text-gray-900`}>
            Reload
          </button>
        </div>
      )}
      {!signedInAsOther && others > 0 && (
        <p>
          <strong>{doors(others)}</strong> {others === 1 ? 'belongs' : 'belong'} to another login. Sign in as them to send.
        </p>
      )}
      {!signedInAsOther && ask && (
        <div>
          <p>
            <strong>{doors(unclaimed.length)}</strong> {unclaimed.length === 1 ? 'has' : 'have'} no name on {unclaimed.length === 1 ? 'it' : 'them'}.
            {knockedWhen(unclaimed)} Did you knock {unclaimed.length === 1 ? 'it' : 'them'}?
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => setNotMine(true)} className={`${button} border-gray-400 bg-white text-gray-900`}>
              Not mine
            </button>
            <button type="button" onClick={onClaim} className={`${button} border-indigo-700 bg-indigo-700 text-white`}>
              Yes, send as {viewerName?.trim().split(/\s+/)[0] || 'me'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
