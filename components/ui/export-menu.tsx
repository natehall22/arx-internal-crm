'use client'

import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'
import type { ExportSheet } from '@/lib/xlsx-export'

/** A server file (its link) or something to do when tapped. */
type Way = string | (() => void)

export type ExportMenuProps = {
  /** Whether this person may take the file (the server's answer, never a guess). false = no Excel and no CSV. */
  canExport?: boolean
  /** Rows already on screen: Excel and CSV are written from them in the browser. The writer loads only when tapped. */
  sheet?: () => ExportSheet
  /** A file the server makes, in place of `sheet`. */
  excel?: Way
  csv?: Way
  /** false = no Print. Default prints the page. */
  print?: false | (() => void)
  /** Only where the page can email (or save) the report today. */
  email?: () => void
}

/** Hand the browser a file. */
export function saveFile(name: string, data: BlobPart | Blob, type: string) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** The ONE Export menu: Excel, CSV, Print, Save / email. */
export function ExportMenu({ canExport = true, sheet, excel, csv, print, email }: ExportMenuProps) {
  const fromSheet = async (kind: 'xlsx' | 'csv') => {
    const { sheetToCsv, sheetToXlsx, exportFileName, XLSX_MIME } = await import('@/lib/xlsx-export')
    const s = sheet!()
    const name = `${exportFileName(s.file)}.${kind}`
    // The mark at the front makes Excel read a CSV's accents rightly.
    if (kind === 'csv') saveFile(name, `\uFEFF${sheetToCsv(s)}`, 'text/csv;charset=utf-8')
    else saveFile(name, sheetToXlsx(s) as BlobPart, XLSX_MIME)
  }
  const file = (key: 'xlsx' | 'csv', label: string, way: Way | undefined): MoreMenuItem[] => {
    if (!canExport) return []
    if (typeof way === 'string') return [{ key, label, href: way }]
    const run = way ?? (sheet ? () => void fromSheet(key) : undefined)
    return run ? [{ key, label, onSelect: run }] : []
  }
  return (
    <MoreMenu
      label="Export"
      items={[
        ...file('xlsx', 'Excel', excel),
        ...file('csv', 'CSV', csv),
        ...(print === false ? [] : [{ key: 'print', label: 'Print', onSelect: print ?? (() => window.print()) }]),
        ...(email ? [{ key: 'email', label: 'Save / email…', onSelect: email }] : []),
      ]}
    />
  )
}
