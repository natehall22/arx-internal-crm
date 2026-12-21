/** @jest-environment node */
/** The shared in-person signing rules (lib/signing/in-person-rules.ts) and the certificate's "Signed in person" block. */
import { buildCertificatePdf } from '@/lib/signing/certificate'
import { inPersonCertificateLines, maskEmail, newSigningCode, phoneDigits, readInPersonInput, staffContactMatch, type InPersonEvidence } from '@/lib/signing/in-person-rules'

const staff = [{ email: 'Riley@Clean.test', phone: '(704) 555-0101' }, { email: null, phone: null }]

describe('in-person rules', () => {
  it('staff contact: email case-blind, phone on its last 10 digits; a real customer passes', () => {
    expect(staffContactMatch({ email: 'riley@clean.TEST', phone: null }, staff)).toBe('email')
    expect(staffContactMatch({ email: 'pat@x.test', phone: '+1 704.555.0101' }, staff)).toBe('phone')
    expect(staffContactMatch({ email: 'pat@x.test', phone: '704 555 9999' }, staff)).toBeNull()
  })

  it('reads the phone input: email required, phone optional but real, GPS only when sane, photo only a small picture', () => {
    expect(readInPersonInput({})).toEqual({ error: expect.any(String) })
    expect(readInPersonInput({ customerEmail: 'pat@x.test', customerPhone: '12' })).toEqual({ error: expect.any(String) })
    const ok = readInPersonInput({ customerEmail: ' Pat@X.test ', customerPhone: '(704) 555-9999', readAloud: true, spanish: true, gps: { lat: 95, lng: 1 }, code: '12 34 56', consent: { accepted: true, version: 'v1' } })
    expect(ok).toMatchObject({ customerEmail: 'pat@x.test', customerPhone: '7045559999', gps: null, code: '123456', consent: { accepted: true, version: 'v1' }, photo: null })
    expect(ok).not.toHaveProperty('readAloud')
    expect(readInPersonInput({ customerEmail: 'pat@x.test', photo: 'data:text/html;base64,AAAA' })).toEqual({ error: expect.any(String) })
    expect(phoneDigits('+1 (704) 555-0101')).toBe('7045550101')
  })

  it('codes are 6 digits with leading zeros kept; emails are masked', () => {
    expect(newSigningCode(() => new Uint8Array([0, 0, 0, 7]))).toBe('000007')
    expect(newSigningCode(() => new Uint8Array([255, 255, 255, 255]))).toMatch(/^\d{6}$/)
    expect(maskEmail('pat@x.test')).toBe('p•••@x.test')
  })
})

describe('certificate', () => {
  const ev: InPersonEvidence = { version: 1, repUserId: 'u1', repName: 'Riley Rep', customerEmail: 'pat@x.test', customerPhone: '7045559999', consentVersion: 'v1-2026-11', consentAt: '2026-12-21T15:01:00Z', gps: { lat: 35.41234, lng: -80.61234, accuracyM: 12 }, ip: '9.9.9.9', userAgent: 'iPhone', codeVerifiedAt: '2026-12-21T15:02:00Z', codeSentTo: 'p•••@x.test', photoPath: 'org/o/x.jpg' }
  const stamp = (iso: string | null) => String(iso)

  it('prints who, where, consent, photo and the code as VERIFIED (no read-aloud line)', () => {
    const lines = inPersonCertificateLines(ev, stamp)
    expect(lines).toEqual(expect.arrayContaining([expect.stringContaining('Riley Rep'), expect.stringContaining('35.41234, -80.61234 (within 12 m)'), 'Signing code: verified 2026-12-21T15:02:00Z (sent to p•••@x.test)', 'Photo: taken at signing and stored with this record']))
    expect(lines.some((l) => /aloud/i.test(l))).toBe(false)
    expect(inPersonCertificateLines({ ...ev, codeVerifiedAt: null, gps: null }, stamp)).toEqual(expect.arrayContaining(['Signing code: not required by the company', 'Location: not shared by the phone']))
  })

  it('the PDF carries the "Signed in person" block only when given', () => {
    const base = { brand: { name: 'Clean Co', legalName: 'Clean Co LLC', addressLine: '', phone: '', email: '' }, certificateId: 'c1', documentTitle: 'Soft wash agreement', documentSha256: 'ab', hashedAt: '2026-12-21T15:03:00Z', provider: 'native', sentAt: null, signers: [], evidence: {}, events: [], generatedAt: '2026-12-21T15:03:00Z' }
    const withIt = buildCertificatePdf({ ...base, inPerson: ev }).toString('latin1')
    expect(withIt).toContain('Signed in person')
    expect(withIt).toContain('Signing code: verified')
    expect(buildCertificatePdf(base).toString('latin1')).not.toContain('Signed in person')
  })
})
