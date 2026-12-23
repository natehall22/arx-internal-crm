'use client'

import { useState } from 'react'

export default function PrintReportButton() {
  const [noDialog, setNoDialog] = useState(false)

  const print = () => {
    let opened = false
    const mark = () => { opened = true }
    window.addEventListener('beforeprint', mark, { once: true })
    // Called straight from the tap: Safari ignores a print that is not the person's own click.
    window.print()
    // Some Safari windows (a home-screen app, a browser inside another app) ignore print() silently: say what to do instead.
    window.setTimeout(() => {
      window.removeEventListener('beforeprint', mark)
      setNoDialog(!opened)
    }, 1000)
  }

  return (
    <span className="inline-flex flex-col items-start gap-1 print:hidden">
      <button type="button" onClick={print} className="min-h-[44px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white">
        Print / Save PDF
      </button>
      {noDialog ? (
        <span role="alert" className="max-w-xs text-sm font-semibold text-[#111]">
          No print window? On iPhone: open this page in Safari, tap Share, then Print. On a Mac: press ⌘P.
        </span>
      ) : null}
    </span>
  )
}
