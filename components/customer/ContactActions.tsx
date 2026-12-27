'use client'

import { Mail, MessageSquare, Phone, type LucideIcon } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'

import { TextCustomerDialog, useTextStatus } from '@/components/customer/TextCustomer'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import {
  CONTACT_KIND_LABELS,
  CONTACT_OUTCOME_LABELS,
  OUTCOMES_FOR_KIND,
  type ContactKind,
  type ContactOutcome,
} from '@/lib/customer-contact'
import { formatPhone, telHref } from '@/lib/format'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { ACTION_COLORS, type ActionColor } from '@/lib/action-colors'

/** One size for every action button: 44px tall, the kit radius, the kit type. */
const BTN = 'inline-flex min-h-tap min-w-tap items-center justify-center gap-1.5 rounded-ui px-3 text-ui-sm font-semibold'

const LONG_PRESS_MS = 550
/** Long enough for the phone/SMS app to take over first, so the question is waiting when they come back. */
const ASK_AFTER_MS = 700

export type LoggedContact = { kind: ContactKind; outcome: ContactOutcome; activityId: string | null }

/** Reasons the in-app Text dialog still opens for (it explains and offers the fix); anything else keeps the phone's own SMS app. */
const DIALOG_BLOCKS = new Set(['no_consent', 'opted_out', 'customer_off', 'bad_number'])

/** A 44px button: tap runs the action, press-and-hold copies the value. */
function ActionLink({ href, label, value, shown, Icon, iconOnly, iconSize = 'h-4 w-4', color, onTap }: { href: string; label: string; value: string; /** Printed on the button on a phone or tablet. */ shown?: string; Icon: LucideIcon; iconOnly: boolean; iconSize?: string; color: ActionColor; onTap: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false)
  const [copied, setCopied] = useState(false)
  const start = () => {
    held.current = false
    timer.current = setTimeout(async () => {
      held.current = true
      try {
        await navigator.clipboard.writeText(value)
        setCopied(true)
        setTimeout(() => setCopied(false), 1800)
      } catch {
        window.prompt('Copy this:', value)
      }
    }, LONG_PRESS_MS)
  }
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
  }
  return (
    <a
      href={href}
      aria-label={copied ? `${label} copied` : `${label}: ${value}. Hold to copy.`}
      title="Tap to open. Hold to copy."
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => {
        if (held.current) e.preventDefault()
        else onTap()
      }}
      className={`${BTN} select-none ${ACTION_COLORS[color]}`}
    >
      <Icon aria-hidden="true" className={iconSize} strokeWidth={1.75} />
      {shown && !copied ? <span aria-hidden="true" className="tabular-nums lg:hidden">{shown}</span> : null}
      <span className={iconOnly ? 'sr-only' : shown && !copied ? 'sr-only lg:not-sr-only' : 'sr-only sm:not-sr-only'}>{copied ? 'Copied' : label}</span>
    </a>
  )
}

type ContactActionsProps = {
  dealId: string | null
  phone: string | null
  email: string | null
  surface?: 'job' | 'sales' | 'overview' | 'other'
  onLogged?: (c: LoggedContact) => void
  /** false = no "+ Log contact" button here; the caller opens the same sheet from its own menu through the ref (Customer File header). */
  showLog?: boolean
  iconOnly?: boolean
  /** Split the set across a row: 'call' = the Call button alone, 'rest' = everything but Call. Both log the same way. */
  part?: 'call' | 'rest'
  /** The Call button says the number below lg (the file header). */
  numberOnCall?: boolean
}

/**
 * Call / Text / Email buttons that log themselves. Tapping one opens the phone, text or mail app as before; when the
 * person comes back, one tap records how it went (it becomes the job's "last customer contact"). "Log" records a
 * contact made from somewhere else (a personal phone, a visit). With no deal there is nowhere to log, so the
 * buttons just open the apps.
 */
export type ContactActionsHandle = { openLog: () => void }

const ContactActions = forwardRef<ContactActionsHandle, ContactActionsProps>(function ContactActions({
  dealId,
  phone,
  email,
  surface = 'other',
  onLogged,
  showLog = true,
  iconOnly = false,
  part,
  numberOnCall = false,
}, ref) {
  const router = useRouter()
  // Texting (switch `texting`): "Text" opens the in-app box that sends from the company number and logs itself. Off, or the
  // customer can't be texted for a reason staff can't fix here: the phone's own texting app, as before.
  const features = useOrgFeatures()
  const textingOn = !!dealId && !!phone && features.texting
  const { data: textData, reload: reloadText } = useTextStatus(dealId, textingOn)
  const inAppText = textingOn && !!textData?.status && (textData.status.state === 'ready' || DIALOG_BLOCKS.has(textData.status.code))
  const [textOpen, setTextOpen] = useState(false)
  const [kind, setKind] = useState<ContactKind | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const clientId = useRef<string | null>(null)
  // A ref, not state: two taps in the same frame both see the old state and would log twice.
  const savingRef = useRef(false)

  const iconSize = part ? 'h-[18px] w-[18px]' : 'h-4 w-4'

  useImperativeHandle(ref, () => ({ openLog: () => ask('call', 0) }))

  // A number that can't be dialled (too short, a word) gets no Call / Text button: a dead link is worse than saying so.
  const tel = phone ? telHref(phone) : null
  const sms = tel ? tel.replace(/^tel:/, 'sms:') : null

  const ask = (k: ContactKind, delay = ASK_AFTER_MS) => {
    if (!dealId) return
    clientId.current = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : null
    setNote('')
    setTimeout(() => setKind(k), delay)
  }

  const save = async (outcome: ContactOutcome) => {
    if (!dealId || !kind || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const res = await fetch(`/api/threads/${dealId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: note, surface, contact: { kind, outcome }, clientId: clientId.current }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Could not log that')
        return
      }
      toast.success(`${CONTACT_KIND_LABELS[kind]} logged`)
      onLogged?.({ kind, outcome, activityId: (data.message?.id as string | undefined) ?? null })
      setKind(null)
      router.refresh()
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <>
      {/* 'rest' joins the row it sits in (/ops/checkups' one button row). */}
      <div className={part === 'rest' ? 'contents' : 'flex flex-wrap items-center gap-2'}>
        {part !== 'rest' && phone && !tel && <span className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink">Can&rsquo;t call or text: check the number</span>}
        {part !== 'rest' && tel && phone && <ActionLink href={tel} label="Call" value={phone} shown={numberOnCall ? formatPhone(phone) : undefined} Icon={Phone} iconOnly={iconOnly} iconSize={iconSize} color="call" onTap={() => ask('call')} />}
        {part !== 'call' && sms && phone && inAppText && dealId && (
          <button
            type="button"
            onClick={() => setTextOpen(true)}
            aria-label={`Text: ${phone}`}
            className={`${BTN} select-none ${ACTION_COLORS.text}`}
          >
            <MessageSquare aria-hidden="true" className={iconSize} strokeWidth={1.75} />
            <span className={iconOnly ? 'sr-only' : 'sr-only sm:not-sr-only'}>Text</span>
          </button>
        )}
        {part !== 'call' && sms && phone && !inAppText && <ActionLink href={sms} label="Text" value={phone} Icon={MessageSquare} iconOnly={iconOnly} iconSize={iconSize} color="text" onTap={() => ask('text')} />}
        {part !== 'call' && email && <ActionLink href={`mailto:${email}`} label="Email" value={email} Icon={Mail} iconOnly={iconOnly} iconSize={iconSize} color="email" onTap={() => ask('email')} />}
        {part !== 'call' && showLog && dealId && (
          <button
            type="button"
            onClick={() => ask('call', 0)}
            className={`${BTN} ${ACTION_COLORS.neutral}`}
          >
            + Log contact
          </button>
        )}
      </div>

      {dealId && inAppText ? (
        <TextCustomerDialog
          dealId={dealId}
          open={textOpen}
          onClose={() => {
            setTextOpen(false)
            void reloadText()
          }}
          onSent={() => router.refresh()}
        />
      ) : null}

      <Dialog open={kind !== null} onOpenChange={(o) => !o && setKind(null)}>
        {kind && (
          <DialogContent title="How did it go?" description="One tap logs it on this customer.">
            <div role="radiogroup" aria-label="Contact type" className="flex flex-wrap gap-2">
              {(['call', 'text', 'email', 'visit'] as ContactKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={`inline-flex h-11 items-center rounded-full border px-4 text-base font-medium ${kind === k ? 'border-[#2c2c2a] bg-[#2c2c2a] text-white' : 'border-gray-300 bg-white text-[#2c2c2a]'}`}
                >
                  {CONTACT_KIND_LABELS[k]}
                </button>
              ))}
            </div>
            <label className="block text-sm font-medium text-[#2c2c2a]">
              Note (optional)
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={1000}
                rows={2}
                className="mt-1 block w-full rounded-lg border border-gray-300 p-2 text-base text-[#2c2c2a]"
                placeholder="e.g. Asked us to call back next month"
              />
            </label>
            <div className="grid gap-2">
              {OUTCOMES_FOR_KIND[kind].map((o) => (
                <button
                  key={o}
                  type="button"
                  disabled={saving}
                  onClick={() => save(o)}
                  className="inline-flex h-12 items-center justify-center rounded-lg bg-[#2c2c2a] px-4 text-base font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                >
                  {CONTACT_OUTCOME_LABELS[o]}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setKind(null)}
                className="inline-flex h-11 items-center justify-center rounded-lg px-4 text-base font-medium text-[#2c2c2a] underline"
              >
                Don’t log
              </button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  )
})

export default ContactActions
