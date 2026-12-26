/** What a signed contract may be uploaded as (client-safe): the extension decides the type it is stored and opened as. */
export const CONTRACT_FILE_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
} as const

export const CONTRACT_FILE_ACCEPT = Object.keys(CONTRACT_FILE_TYPES).map((e) => `.${e}`).join(',')
/** The storage bucket's own limit. */
export const MAX_CONTRACT_FILE_BYTES = 50 * 1024 * 1024

export function contractFileExtension(name: unknown): keyof typeof CONTRACT_FILE_TYPES | null {
  const ext = typeof name === 'string' ? /\.([a-z]+)$/i.exec(name.trim())?.[1]?.toLowerCase() : undefined
  return ext && Object.prototype.hasOwnProperty.call(CONTRACT_FILE_TYPES, ext) ? (ext as keyof typeof CONTRACT_FILE_TYPES) : null
}

/** The `data-fix` name of the row that finishes a saved signed contract, for the header's button (components/needs-you/FixSpotlight.tsx). */
export const UPLOAD_SPOT = 'unfinished_upload'
