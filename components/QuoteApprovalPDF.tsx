/**
 * The record of an online quote approval, rendered from the approval's own SNAPSHOT (never from the live proposal), so the
 * file is exactly what the customer agreed to: items and options with quantity and description, tax per rate, total,
 * deposit, the terms text, and the typed name + time + IP. Company brand only (customer document).
 * Server-rendered with `renderToBuffer` (lib/quotes/pdf.ts); same react-pdf stack as ProposalPDFv2, which is a roofing
 * marketing document and is left untouched.
 */
import React from 'react'
import { Document, Image, Page, Text, View, StyleSheet } from '@react-pdf/renderer'

import { DOOR_SALE_CANCEL_STATEMENT, type DoorSaleCancelNotice } from '@/lib/contracts/terms'
import { formatCents, formatDate, formatDateTime } from '@/lib/format'
import { quantityWithUnit } from '@/lib/price-list'
import { recurringValueLines } from '@/lib/quotes/recurring'

export type QuoteApprovalPdfData = {
  company: { name: string; phone?: string; email?: string; address?: string }
  /** `false` = no price per line and no subtotal (the company's "Show line prices" setting at signing). Absent = prices print. */
  linePrices?: false
  /** The company's own name for its agreement when this was approved (snapshot): the PDF's heading. Absent = "Approved Quote", as always. */
  agreementName?: string
  number: string | null
  title: string | null
  customerName: string
  customerAddress: string
  lines: Array<{ name: string; description: string; quantity: number | null; unit: string; optional: boolean; chosen: boolean; cents: number }>
  subtotalCents: number
  discountCents: number
  taxLines: Array<{ name: string; percent: number; amount_cents: number }>
  taxCents: number
  totalCents: number
  deposit: { cents: number; label: string }
  terms: string
  /** Recurring service lines (service plans) shown and approved; absent on a quote with none, so every other PDF is unchanged. */
  recurring?: Array<{ name: string; description: string; detail: string; termsLine: string; optional: boolean; chosen: boolean; firstSeasonCents: number; priceCents?: number; package?: { termMonths: number; months: number; taxable: boolean }; oneVisit?: boolean }>
  approval: { typedName: string; approvedAt: string; ip: string | null }
  /** A door soft wash: the signature the customer drew with a finger (PNG data URL). Absent = typed name only, as before. */
  drawnSignature?: string
  /**
   * A door sale (16 CFR 429): the cancel statement is printed in bold beside the signature and the filled-in Notice of Cancellation
   * follows TWICE (the buyer's two copies), all in bold type of 10 points or more. Absent = every other approval, unchanged.
   */
  doorNotice?: DoorSaleCancelNotice
  /** Signed on the rep's phone: who the rep was and whether a code was verified (the certificate has the rest). */
  inPerson?: { repName: string; codeVerified: boolean }
}

const ink = '#2c2c2a'
const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, color: ink, fontFamily: 'Helvetica' },
  brand: { fontSize: 16, fontWeight: 'bold' },
  small: { fontSize: 9 },
  h1: { fontSize: 20, fontWeight: 'bold', marginTop: 16 },
  h2: { fontSize: 12, fontWeight: 'bold', marginTop: 16, marginBottom: 4 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3, borderBottomWidth: 0.5, borderBottomColor: '#999999' },
  name: { flexGrow: 1, flexShrink: 1, paddingRight: 8 },
  desc: { fontSize: 9, marginTop: 1 },
  total: { fontSize: 12, fontWeight: 'bold' },
  box: { marginTop: 18, padding: 10, borderWidth: 1, borderColor: ink },
  /** 16 CFR 429.1(a)/(b): bold face, at least 10 points. Named so a test can hold the rule. */
  cancelStatement: { fontFamily: 'Helvetica-Bold', fontSize: 11, marginBottom: 8 },
  noticeTitle: { fontFamily: 'Helvetica-Bold', fontSize: 16, marginBottom: 10, textTransform: 'uppercase' },
  noticeText: { fontFamily: 'Helvetica-Bold', fontSize: 10.5, marginBottom: 8, lineHeight: 1.35 },
})

/** One copy of the Notice of Cancellation (the PDF prints two). */
function NoticeCopy({ n }: { n: DoorSaleCancelNotice }) {
  return (
    <Page size="LETTER" style={styles.page}>
      <View>
        <Text style={styles.noticeTitle}>{n.title}</Text>
        <Text style={styles.noticeText}>Date of transaction: {n.transactionDate}</Text>
        {n.paragraphs.map((p, i) => <Text key={i} style={styles.noticeText}>{p}</Text>)}
        {n.seller.map((l, i) => <Text key={`s${i}`} style={{ ...styles.noticeText, marginBottom: 1 }}>{l}</Text>)}
        <Text style={{ ...styles.noticeText, marginTop: 8 }}>{n.deadlineLine}.</Text>
        <Text style={{ ...styles.noticeText, marginTop: 16 }}>{n.cancelLine}</Text>
        <Text style={{ ...styles.noticeText, marginTop: 24 }}>________________________          ______________________________________</Text>
        <Text style={styles.noticeText}>(Date)                                            (Buyer’s signature)</Text>
      </View>
    </Page>
  )
}

export function QuoteApprovalPDF({ data }: { data: QuoteApprovalPdfData }) {
  const chosen = data.lines.filter((l) => l.chosen)
  const left = data.lines.filter((l) => !l.chosen)
  const hide = data.linePrices === false
  const qty = (l: QuoteApprovalPdfData['lines'][number]) => { const t = hide && l.unit === 'percent' ? '' : quantityWithUnit(l.quantity, l.unit); return t ? ` (${t})` : '' }
  const c = data.company
  // A recurring-only quote has no one-time lines: no one-time heading, subtotal or total.
  const hasOneTime = chosen.length > 0 || !(data.recurring && data.recurring.length > 0)
  return (
    <Document>
      <Page size="LETTER" style={styles.page}>
        <Text style={styles.brand}>{c.name}</Text>
        <Text style={styles.small}>{[c.phone, c.email, c.address].filter(Boolean).join('  |  ')}</Text>
        {data.agreementName ? (
          <>
            <Text style={styles.h1}>{data.agreementName}</Text>
            <Text style={{ marginTop: 2, marginBottom: 6 }}>{`Quote${data.number ? ` ${data.number},` : ''} approved ${formatDate(data.approval.approvedAt)}`}</Text>
          </>
        ) : <Text style={styles.h1}>Approved Quote{data.number ? ` ${data.number}` : ''}</Text>}
        {data.title ? <Text>{data.title}</Text> : null}
        <Text style={{ marginTop: 6 }}>{data.customerName}</Text>
        <Text>{data.customerAddress}</Text>

        {hasOneTime ? <Text style={styles.h2}>What was approved</Text> : null}
        {chosen.map((l, i) => (
          <View key={i} style={styles.row} wrap={false}>
            <View style={styles.name}>
              <Text>{l.name}{qty(l)}{l.optional ? '  (optional, selected)' : ''}</Text>
              {l.description ? <Text style={styles.desc}>{l.description}</Text> : null}
            </View>
            {hide && l.cents >= 0 ? null : <Text>{formatCents(l.cents)}</Text>}
          </View>
        ))}
        {left.length > 0 ? (
          <View>
            <Text style={styles.h2}>Options not selected (not part of this price)</Text>
            {left.map((l, i) => (
              <Text key={i} style={styles.small}>{l.name}{qty(l)}</Text>
            ))}
          </View>
        ) : null}

        {hasOneTime ? <View style={{ marginTop: 12 }}>
          {hide ? null : <View style={styles.row}><Text>Subtotal</Text><Text>{formatCents(data.subtotalCents)}</Text></View>}
          {data.discountCents > 0 ? <View style={styles.row}><Text>Discount</Text><Text>-{formatCents(data.discountCents)}</Text></View> : null}
          {data.taxLines.length > 0
            ? data.taxLines.map((t, i) => <View key={i} style={styles.row}><Text>{t.name} ({t.percent}%)</Text><Text>{formatCents(t.amount_cents)}</Text></View>)
            : data.taxCents > 0 ? <View style={styles.row}><Text>Sales tax</Text><Text>{formatCents(data.taxCents)}</Text></View> : null}
          <View style={styles.row}><Text style={styles.total}>Total</Text><Text style={styles.total}>{formatCents(data.totalCents)}</Text></View>
          {data.deposit.cents > 0 ? <View style={styles.row}><Text>{data.deposit.label}</Text><Text>{formatCents(data.deposit.cents)}</Text></View> : null}
        </View> : null}

        {data.recurring && data.recurring.some((r) => r.chosen) ? (
          <View wrap={false}>
            <Text style={styles.h2}>{data.recurring.every((r) => r.oneVisit) ? 'Service approved' : 'Recurring service approved'}</Text>
            {data.recurring.filter((r) => r.chosen).map((r, i) => (
              <View key={i} style={styles.row}>
                <View style={styles.name}>
                  <Text>{r.name}{r.optional ? '  (optional, selected)' : ''}</Text>
                  <Text style={styles.desc}>{r.detail}</Text>
                  {r.description ? <Text style={styles.desc}>{r.description}</Text> : null}
                </View>
              </View>
            ))}
            {Array.from(new Set(data.recurring.filter((r) => r.chosen).map((r) => r.termsLine))).map((t, i) => <Text key={i} style={{ marginTop: 3 }}>{t}</Text>)}
            {/* A package prints its term total; ordinary plans keep the first-season estimate (recurringValueLines, one wording rule). */}
            {recurringValueLines(data.recurring).map((t, i) => <Text key={`v${i}`} style={[styles.small, { marginTop: 3 }]}>{t}</Text>)}
            {data.recurring.some((r) => !r.chosen) ? <Text style={styles.small}>Not selected: {data.recurring.filter((r) => !r.chosen).map((r) => r.name).join(', ')}</Text> : null}
          </View>
        ) : null}

        {data.terms ? (
          <View wrap={false}>
            <Text style={styles.h2}>Terms agreed to</Text>
            <Text>{data.terms}</Text>
          </View>
        ) : null}

        <View style={styles.box} wrap={false}>
          {data.doorNotice ? <Text style={styles.cancelStatement}>{DOOR_SALE_CANCEL_STATEMENT}</Text> : null}
          <Text style={{ fontWeight: 'bold' }}>{data.inPerson ? `Signed in person by ${data.approval.typedName}` : `Approved online by ${data.approval.typedName}`}</Text>
          <Text>{formatDateTime(data.approval.approvedAt)}{data.approval.ip ? `  |  IP ${data.approval.ip}` : ''}</Text>
          {data.drawnSignature ? (
            <>
              {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
              <Image src={data.drawnSignature} style={{ width: 200, height: 75, marginTop: 6, objectFit: 'contain' }} />
              <Text style={styles.small}>The customer typed their name, signed with a finger on screen and agreed to the terms above.</Text>
            </>
          ) : (
            <Text style={styles.small}>The customer typed their name and agreed to the terms above.</Text>
          )}
          {data.inPerson ? <Text style={styles.small}>Signed on the phone of {data.inPerson.repName}, a company representative{data.inPerson.codeVerified ? ', after the customer typed in a code sent to their own email' : ''}. See the certificate of completion.</Text> : null}
        </View>
      </Page>
      {data.doorNotice ? <NoticeCopy n={data.doorNotice} /> : null}
      {data.doorNotice ? <NoticeCopy n={data.doorNotice} /> : null}
    </Document>
  )
}
