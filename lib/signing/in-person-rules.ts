/**
 * Signing IN PERSON on a staff member's phone: the pure rules (client-safe, no imports beyond types). The server side is
 * lib/signing/in-person.ts. ONE path for every document a customer signs on the rep's device: the door soft wash today, the
 * generic Forms engine (signature requests) next — both read the same input, run the same checks and store the same evidence.
 */

/** A signing code: 6 digits, good for 10 minutes, 5 wrong tries ends it. */
export const IN_PERSON_CODE_DIGITS = 6
export const IN_PERSON_CODE_TTL_MS = 10 * 60_000
export const IN_PERSON_CODE_MAX_TRIES = 5
/** Most codes for one document in 10 minutes, and most codes one rep can ask for in an hour (a stolen phone cannot spray mail). */
export const IN_PERSON_CODE_SENDS_PER_SUBJECT = 3
export const IN_PERSON_CODE_SENDS_PER_REP_HOUR = 20
/** The optional photo (a JPEG data URL, already shrunk on the phone): at most ~2.5 MB of picture. */
export const IN_PERSON_PHOTO_MAX_CHARS = 3_500_000

export type InPersonGps = { lat: number; lng: number; accuracyM: number | null }

/** What is stored with a signature taken in person (the certificate prints it; the approval snapshot / document row keeps it). */
export type InPersonEvidence = {
  version: 1
  repUserId: string
  repName: string
  /** The customer's OWN contact, as typed on the rep's phone (never a staff member's; refused before this is made). */
  customerEmail: string
  customerPhone: string | null
  /** The rep ticked "I read the cancellation rights aloud" (door sales; null where the document has none). */
  readAloudAt: string | null
  consentVersion: string
  consentAt: string
  gps: InPersonGps | null
  ip: string | null
  userAgent: string | null
  /** Set only when the company requires a code and the customer typed it back. */
  codeVerifiedAt: string | null
  /** Where the code went, masked ("p•••@example.com"). */
  codeSentTo: string | null
  /** The optional photo, in the private files bucket. */
  photoPath: string | null
}

export type InPersonInput = {
  customerEmail: string
  customerPhone: string | null
  readAloud: boolean
  consent: { accepted: boolean; version: string | null }
  gps: InPersonGps | null
  code: string | null
  photo: string | null
  /** One per signing attempt on the phone (made when the page opens): a retry of the same attempt stores the photo once. */
  attemptKey: string | null
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/

export function normalizeContactEmail(raw: unknown): string | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return v.length <= 200 && EMAIL_RE.test(v) ? v : null
}

/** The last 10 digits of a US number ("(704) 555-0101", "+1 704-555-0101" → "7045550101"); null when fewer than 10. */
export function phoneDigits(raw: unknown): string | null {
  const d = String(raw ?? '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : null
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/** Pure: read what the rep's phone sent. Email required; phone optional but must be a real number when given. */
export function readInPersonInput(body: unknown): InPersonInput | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const customerEmail = normalizeContactEmail(b.customerEmail)
  if (!customerEmail) return { error: 'Enter the customer’s own email' }
  const rawPhone = typeof b.customerPhone === 'string' ? b.customerPhone.trim() : ''
  const customerPhone = rawPhone ? phoneDigits(rawPhone) : null
  if (rawPhone && !customerPhone) return { error: 'That mobile number doesn’t look right' }
  const c = (b.consent && typeof b.consent === 'object' ? b.consent : {}) as Record<string, unknown>
  const g = (b.gps && typeof b.gps === 'object' ? b.gps : null) as Record<string, unknown> | null
  const lat = g ? num(g.lat) : null
  const lng = g ? num(g.lng) : null
  const gps = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng, accuracyM: g ? num(g.accuracyM) : null } : null
  const code = typeof b.code === 'string' && b.code.replace(/\D/g, '').length === IN_PERSON_CODE_DIGITS ? b.code.replace(/\D/g, '') : null
  const photo = typeof b.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length <= IN_PERSON_PHOTO_MAX_CHARS ? b.photo : null
  if (typeof b.photo === 'string' && b.photo && !photo) return { error: 'The photo is too big or not a picture. Take it again or skip it.' }
  return {
    customerEmail,
    customerPhone,
    readAloud: b.readAloud === true,
    consent: { accepted: c.accepted === true, version: typeof c.version === 'string' ? c.version : null },
    gps,
    code,
    photo,
    attemptKey: typeof b.attemptKey === 'string' && /^[a-z0-9-]{8,64}$/i.test(b.attemptKey) ? b.attemptKey : null,
  }
}

export type StaffContact = { email: string | null; phone: string | null }

/**
 * Pure: is the "customer's" email or mobile actually a staff member's? A signed copy, a code or a cancellation notice sent to
 * the rep's own inbox would prove nothing, so this is refused. Compared case-blind (email) and on the last 10 digits (phone).
 */
export function staffContactMatch(contact: { email: string | null; phone: string | null }, staff: StaffContact[]): 'email' | 'phone' | null {
  const email = normalizeContactEmail(contact.email)
  const phone = phoneDigits(contact.phone)
  for (const s of staff) {
    if (email && normalizeContactEmail(s.email) === email) return 'email'
  }
  for (const s of staff) {
    if (phone && phoneDigits(s.phone) === phone) return 'phone'
  }
  return null
}

/** "p•••@example.com" — enough for the customer to know which inbox to open, not enough to read the address off a screen. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@')
  if (!user || !domain) return '•••'
  return `${user.slice(0, 1)}•••@${domain}`
}

/** A fresh 6-digit code from a crypto source ('000000'–'999999', leading zeros kept). */
export function newSigningCode(random: (n: number) => Uint8Array): string {
  const b = random(4)
  const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0
  return String(n % 10 ** IN_PERSON_CODE_DIGITS).padStart(IN_PERSON_CODE_DIGITS, '0')
}

/** The lines the completion certificate prints for a signature taken in person (one list, for every document kind). */
export function inPersonCertificateLines(e: InPersonEvidence, stamp: (iso: string | null) => string): string[] {
  return [
    `Representative: ${e.repName || '(no name)'} — the customer signed on this person’s phone`,
    `Customer’s own contact: ${e.customerEmail}${e.customerPhone ? `, mobile ${e.customerPhone}` : ''} (checked against every staff email and phone)`,
    ...(e.readAloudAt ? [`Cancellation rights read aloud by the representative: confirmed ${stamp(e.readAloudAt)}`] : []),
    `Agreed to sign electronically (notice ${e.consentVersion}) ${stamp(e.consentAt)}`,
    `Location: ${e.gps ? `${e.gps.lat.toFixed(5)}, ${e.gps.lng.toFixed(5)}${e.gps.accuracyM != null ? ` (within ${Math.round(e.gps.accuracyM)} m)` : ''}` : 'not shared by the phone'}`,
    `Device / browser: ${e.userAgent ? (e.userAgent.length > 110 ? `${e.userAgent.slice(0, 107)}...` : e.userAgent) : 'not recorded'}${e.ip ? `   IP ${e.ip}` : ''}`,
    e.codeVerifiedAt ? `Signing code: verified ${stamp(e.codeVerifiedAt)}${e.codeSentTo ? ` (sent to ${e.codeSentTo})` : ''}` : 'Signing code: not required by the company',
    e.photoPath ? 'Photo: taken at signing and stored with this record' : 'Photo: none taken',
  ]
}
