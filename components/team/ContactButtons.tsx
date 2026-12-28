import { Mail, MessageSquare, Phone, type LucideIcon } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { ACTION_COLORS } from '@/lib/action-colors'
import { cn } from '@/lib/cn'
import { mailtoHref, telHref } from '@/lib/format'

function Action({ href, label, who, main, icon: Icon }: { href: string; label: string; who: string; main?: boolean; icon: LucideIcon }) {
  return (
    <a href={href} aria-label={`${label} ${who}`} className={cn('inline-flex min-h-[60px] flex-1 flex-col items-center justify-center gap-1 rounded-ui px-3 text-ui-base font-semibold', main ? buttonVariants({ variant: 'primary' }) : ACTION_COLORS.neutral)}>
      <Icon aria-hidden className="h-5 w-5" />
      {label}
    </a>
  )
}

/** What a tap can dial or write to; an extension is shown elsewhere but not dialled. */
export const dialHref = (phone: string | null) => telHref(phone?.split(/ext|x|#/i)[0])

/** One-tap Call / Text / Email on a profile; Call is the one main button. Only what there is a number or address for. */
export function ContactButtons({ name, phone, email }: { name: string; phone: string | null; email: string | null }) {
  const tel = dialHref(phone)
  const mail = mailtoHref(email)
  if (!tel && !mail) return null
  return (
    <div className="flex gap-2">
      {tel ? <Action href={tel} label="Call" who={name} main icon={Phone} /> : null}
      {tel ? <Action href={tel.replace(/^tel:/, 'sms:')} label="Text" who={name} icon={MessageSquare} /> : null}
      {mail ? <Action href={mail} label="Email" who={name} icon={Mail} /> : null}
    </div>
  )
}
