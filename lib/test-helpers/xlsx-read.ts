import { strFromU8, unzipSync } from 'fflate'

/** A test's reader for the one writer (lib/xlsx-export.ts): every cell of the sheet, with its style number. */
export function readXlsx(bytes: Uint8Array) {
  const zip = unzipSync(bytes)
  const xml = strFromU8(zip['xl/worksheets/sheet1.xml'])
  const un = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  const rows: Array<Array<{ v: string | number | null; s: number; text: boolean }>> = []
  for (const row of Array.from(xml.matchAll(/<row r="(\d+)">(.*?)<\/row>/g))) {
    const cells: (typeof rows)[number] = []
    for (const c of Array.from(row[2].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/g))) {
      const col = c[1].split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
      const text = c[2].includes('inlineStr')
      const inner = c[3] ?? ''
      const v = inner === '' ? null : text ? un(/<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '') : Number(/<v>(.*?)<\/v>/.exec(inner)?.[1])
      cells[col] = { v, s: Number(/s="(\d+)"/.exec(c[2])?.[1] ?? 0), text }
    }
    rows[Number(row[1]) - 1] = cells
  }
  return { rows, xml, names: Object.keys(zip) }
}
