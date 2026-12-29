'use client'

import { useEffect } from 'react'

import { Button } from '@/components/ui/button'

export default function PrintButton({ invoiceNumber }: { invoiceNumber?: string }) {
  // The browser offers the page title as the PDF's file name.
  useEffect(() => {
    if (invoiceNumber) document.title = `Invoice ${invoiceNumber}`
  }, [invoiceNumber])
  return <Button className="no-print" onClick={() => window.print()}>Print or save as PDF</Button>
}
