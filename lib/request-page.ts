/**
 * A company's own request page, https://<company>/request: the rules and the page itself (pure; no database, no React).
 *
 * One plain HTML page with no script at all, so it opens fast, works everywhere, and carries nothing of ours: the company's name,
 * logo, button color and phone only. Which company comes from the web address, never from the page. The form posts back to the same
 * address. Server side: lib/request-page-server.ts. On or off = the page's own lead source (Admin → Campaigns → Connect your website).
 */
import { customerButton } from '@/lib/company-look'
import { telHref } from '@/lib/format'
import { escapeHtml } from '@/lib/html'
import { LEAD_FORM_HONEYPOT_FIELD } from '@/lib/lead-intake'

export const REQUEST_PAGE_PATH = '/request'
export const REQUEST_PAGE_SOURCE_NAME = 'Request page'
export const REQUEST_PAGE_SETTINGS_KEY = 'requestPage'
/** Most requests a day until the owner changes it. Lower than a pasted form's: this address is easy to find. */
export const REQUEST_PAGE_DAILY_CAP = 50

/** `orgs.settings.requestPage.sourceId`: the lead source behind the page. The page is on when that source is on; there is no second switch. */
export function requestPageSourceId(settings: unknown): string | null {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>)[REQUEST_PAGE_SETTINGS_KEY] : null
  const id = s && typeof s === 'object' ? (s as Record<string, unknown>).sourceId : null
  return typeof id === 'string' && id ? id : null
}

/** Links an owner copies. `from` says which one brought the person. */
export const REQUEST_LINKS = [
  { from: 'google', label: 'Google Business' },
  { from: 'facebook', label: 'Facebook' },
  { from: 'website', label: 'Your website' },
  { from: 'qr', label: 'QR code' },
] as const

/** `?from=`: short plain words only (a link maker may add their own, like "truck"); anything else is dropped. */
export function cleanFrom(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return /^[a-z0-9][a-z0-9 _-]{0,29}$/.test(s) ? s.replace(/[ _]+/g, '-') : null
}
export function fromLabel(from: string): string {
  const known = REQUEST_LINKS.find((l) => l.from === from)?.label
  const words = from.replace(/-/g, ' ')
  return known ?? words.charAt(0).toUpperCase() + words.slice(1)
}

export type RequestCompany = { name: string; phone: string; hasLogo: boolean; logoVersion: string | null; color: string; services: string[]; /** The company's own privacy page. */ privacyUrl?: string | null }
export const REQUEST_FIELDS = ['name', 'phone', 'email', 'address', 'service_requested', 'message'] as const
export type RequestField = (typeof REQUEST_FIELDS)[number]
export type RequestValues = Partial<Record<RequestField | 'from', string>>
export const REQUEST_MAX: Readonly<Record<RequestField, number>> = { name: 120, phone: 40, email: 200, address: 300, service_requested: 120, message: 2000 }

/** What is wrong with the form, in words that say what to do. Null = fine. */
export function requestProblem(v: RequestValues, reachable: boolean): { field: RequestField; text: string } | null {
  if (!v.name) return { field: 'name', text: 'Please enter your name.' }
  if (!v.phone && !v.email) return { field: 'phone', text: 'Please enter a phone number or an email, so we can reach you.' }
  if (!reachable) return { field: v.phone ? 'phone' : 'email', text: v.phone ? 'Please check your phone number. It looks too short.' : 'Please check your email address.' }
  return null
}

const e = (s: string) => escapeHtml(s).replace(/'/g, '&#39;')

const CSS = `*{box-sizing:border-box}
body{margin:0;background:#f5f4f0;color:#1f1f1d;font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:560px;margin:0 auto;padding:max(20px,env(safe-area-inset-top)) 16px 48px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:64px;margin-bottom:16px}
header img{display:block;max-width:200px;max-height:72px;width:auto;height:auto}
.co{font-size:20px;font-weight:700;line-height:1.25;overflow-wrap:anywhere}
.call{flex:none;display:inline-flex;align-items:center;min-height:44px;padding:0 4px;color:#1f1f1d;font-weight:600;text-underline-offset:4px;white-space:nowrap}
.link{display:inline-flex;align-items:center;min-height:44px;color:#1f1f1d;font-weight:600;text-underline-offset:4px;white-space:nowrap}
.card{background:#fff;border:1px solid #dedbd2;border-radius:18px;padding:24px 20px;box-shadow:0 1px 2px rgba(31,31,29,.05),0 12px 32px rgba(31,31,29,.06)}
h1{margin:0;font-size:28px;line-height:1.2;letter-spacing:-.01em;overflow-wrap:anywhere}
p{margin:8px 0 0}
label{display:block;margin:20px 0 6px;font-weight:600}
input,select,textarea{display:block;width:100%;min-height:50px;padding:12px 14px;border:1px solid #87857c;border-radius:10px;background:#fff;color:#1f1f1d;font:inherit;-webkit-appearance:none;appearance:none}
select{padding-right:40px;background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='9' fill='none' stroke='%231f1f1d' stroke-width='2'%3E%3Cpath d='m1 1 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 14px center}
textarea{min-height:120px;resize:vertical}
input:focus,select:focus,textarea:focus,button:focus-visible,a:focus-visible{outline:3px solid #1f1f1d;outline-offset:2px}
.bad{border:2px solid #b3261e}
.err{margin:16px 0 0;padding:12px 14px;border-radius:10px;border:1px solid #b3261e;background:#fdf1f0;font-weight:600}
.two{display:grid;gap:0 14px}
.hint{margin:6px 0 0;font-size:16px}
header .call,.btn{white-space:nowrap}
button,.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:54px;margin-top:24px;padding:12px 20px;border:0;border-radius:12px;font:inherit;font-size:18px;font-weight:700;text-decoration:none;cursor:pointer}
.note{font-size:16px;margin-top:14px}
.trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.ok{display:flex;align-items:center;justify-content:center;width:56px;height:56px;margin:0 0 16px;border-radius:50%}
@media(min-width:560px){main{padding-top:40px}.card{padding:36px}h1{font-size:32px}.two{grid-template-columns:1fr 1fr}}`

export type RequestView =
  | { kind: 'form'; values: RequestValues; problem?: { field?: RequestField; text: string } | null }
  | { kind: 'thanks' }
  | { kind: 'closed' }

/** The whole page. Every value a person or a company typed is escaped here and nowhere else. */
export function renderRequestPage(company: RequestCompany | null, view: RequestView): string {
  const name = company?.name || ''
  const btn = customerButton(company?.color)
  const tel = telHref(company?.phone)
  const call = company?.phone && tel ? `<a class="call" href="${e(tel)}">${e(company.phone)}</a>` : ''
  const logo = company?.hasLogo ? `<img src="/api/company-logo${company.logoVersion ? `?v=${encodeURIComponent(company.logoVersion)}` : ''}" alt="${e(name)}">` : `<span class="co">${e(name)}</span>`
  const fill = `background:${btn.fill};color:${btn.text}`
  const title = view.kind === 'thanks' ? 'Request sent' : view.kind === 'closed' ? 'This page isn’t available' : 'Send us a request'
  let body: string
  if (view.kind === 'closed') {
    body = `<h1>This page isn’t available</h1><p>${call ? `Please call ${e(name || 'us')} instead.` : 'Please contact the company another way.'}</p>${call ? `<a class="btn" style="${fill}" href="${e(tel!)}">Call ${e(company!.phone)}</a>` : ''}`
  } else if (view.kind === 'thanks') {
    body = `<span class="ok" style="${fill}" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7"/></svg></span><h1>Thanks. We got your request.</h1><p>${e(name || 'We')} will contact you about it soon.</p>${call ? `<p>Need to reach us sooner?</p><a class="btn" style="${fill}" href="${e(tel!)}">Call ${e(company!.phone)}</a>` : ''}`
  } else {
    const v = view.values
    const bad = view.problem?.field
    const val = (f: RequestField) => e(v[f] ?? '')
    const flag = (f: RequestField) => (bad === f ? ' class="bad" aria-invalid="true" aria-describedby="err"' : '')
    const input = (f: RequestField, label: string, attrs: string) => `<div><label for="${f}">${label}</label><input id="${f}" name="${f}" maxlength="${REQUEST_MAX[f]}" value="${val(f)}" ${attrs}${flag(f)}></div>`
    const services = company?.services ?? []
    body = `<h1>How can we help?</h1><p>Tell us what you need and how to reach you.</p>
${view.problem ? `<p class="err" id="err" role="alert">${e(view.problem.text)}</p>` : ''}
<form method="post" action="${REQUEST_PAGE_PATH}">
${input('name', 'Your name', 'type="text" autocomplete="name" required')}
<div class="two">
${input('phone', 'Phone', 'type="tel" inputmode="tel" autocomplete="tel"')}
${input('email', 'Email', 'type="email" inputmode="email" autocomplete="email"')}
</div>
<p class="hint">A phone number or an email is enough.</p>
${input('address', 'Address', 'type="text" autocomplete="street-address"')}
${services.length ? `<label for="service_requested">What do you need?</label><select id="service_requested" name="service_requested"><option value="">Choose one</option>${services.map((s) => `<option${s === v.service_requested ? ' selected' : ''}>${e(s)}</option>`).join('')}</select>` : ''}
<label for="message">Message</label><textarea id="message" name="message" rows="4" maxlength="${REQUEST_MAX.message}">${val('message')}</textarea>
<div class="trap" aria-hidden="true"><label for="${LEAD_FORM_HONEYPOT_FIELD}">Leave this empty</label><input id="${LEAD_FORM_HONEYPOT_FIELD}" name="${LEAD_FORM_HONEYPOT_FIELD}" type="text" tabindex="-1" autocomplete="off"></div>
${v.from ? `<input type="hidden" name="from" value="${e(v.from)}">` : ''}
<button type="submit" style="${fill}">Send request</button>
<p class="note">${e(name || 'We')} will contact you about this request.${company?.privacyUrl ? ` <a class="link" href="${e(company.privacyUrl)}" rel="noopener noreferrer">Privacy policy</a>` : ''}</p>
</form>`
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light">
<title>${e(name ? `${title} · ${name}` : title)}</title>${company ? '<link rel="icon" href="/api/company-icon">' : ''}
<style>${CSS}</style></head>
<body><main>${company ? `<header>${logo}${view.kind === 'closed' ? '' : call}</header>` : ''}
<div class="card">${body}</div></main></body></html>`
}

/** The button an owner pastes into their own website: a plain link, nothing secret in it. */
export function websiteButtonHtml(link: string, color: string): string {
  const btn = customerButton(color)
  return `<a href="${e(link)}" style="display:inline-block;padding:14px 26px;border-radius:10px;background:${btn.fill};color:${btn.text};font-size:17px;font-weight:700;text-decoration:none">Send us a request</a>`
}
