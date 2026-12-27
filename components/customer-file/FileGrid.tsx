/**
 * The file below its header. Phone order: the work, then the rest (`more`). From lg: the work and `more` on two thirds,
 * money and the notes down the side.
 */
export default function FileGrid({ money, notes, more, children }: { money: React.ReactNode; notes: React.ReactNode; more: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
      <div className="min-w-0 space-y-4">
        <div className="file-quiet min-w-0 space-y-4">{children}</div>
        <div className="min-w-0 space-y-4">{more}</div>
      </div>
      {/* On a phone only a money card the header cannot stand in for shows, above the list. */}
      <div className="min-w-0 space-y-4 max-lg:contents">
        {money}
        <div className="min-w-0 max-lg:hidden">{notes}</div>
      </div>
    </div>
  )
}
