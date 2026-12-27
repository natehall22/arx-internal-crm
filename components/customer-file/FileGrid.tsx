/**
 * The file below its header. Phone order is the DOM order: reach them, what is owed, the list and the work, then the rest.
 * From lg: the work on two thirds, contact, money and the rest down the side.
 */
export default function FileGrid({ contact, money, side, children }: { contact: React.ReactNode; money: React.ReactNode; side: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr] lg:items-start">
      <div className="min-w-0 lg:col-start-2 lg:row-start-1">{contact}</div>
      <div className="min-w-0 empty:hidden lg:col-start-2 lg:row-start-2">{money}</div>
      <div className="file-quiet min-w-0 space-y-4 lg:col-start-1 lg:row-span-3 lg:row-start-1">{children}</div>
      <div className="min-w-0 space-y-4 lg:col-start-2 lg:row-start-3">{side}</div>
    </div>
  )
}
