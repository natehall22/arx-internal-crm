/**
 * The product's own Terms of Service and Privacy Policy, for the companies that subscribe (wording approved by Nathan, 2026-12-28).
 * Shown at /terms and /privacy only when lib/front-page.ts says the new front page shows; every other address keeps its page as it was.
 * Change a promise here only when the product or the owner's rule has really changed.
 */
import { resolveOrgBrand } from '@/lib/org-brand'
import { PRODUCT_NAME } from '@/lib/product'

export type Item = string | { label: string; text: string }
export type Section = { title: string; body?: string[]; list?: Item[]; after?: string }
export type Legal = { title: string; intro: string[]; sections: Section[] }

const P = PRODUCT_NAME
const COMPANY = `${P} LLC`
/** For now the product shares the founder's office and inbox, so both come from the one place they are kept (Nathan, 2026-12-28). */
const office = resolveOrgBrand({ original_brand: true })
const EMAIL = office.email
const CONTACT = `${COMPANY}, ${(office.documentAddress ?? office.address).replace(/\n/g, ', ')}. ${EMAIL}`

/** The day both pages take effect. */
export const EFFECTIVE = 'January 1, 2027'

export const TERMS: Legal = {
  title: 'Terms of Service',
  intro: [
    `These terms are between ${COMPANY} (“${P}”, “we”) and the company that subscribes (“you”). They also cover everyone you give a login or a work link. If you agree for a company, you confirm that you are allowed to.`,
    'The short version: your data is yours, we do not sell it, we do not market to your customers, and you can cancel any time.',
  ],
  sections: [
    { title: '1. Your data is yours', body: ['You own what you put in: customers, photos, prices, documents and records. You let us store, copy and process it so we can run the service, keep it secure and support you. We do not sell it. You confirm that you have the right to put it in.', 'Your customers are your customers. We do not market to them.'] },
    { title: '2. The service', body: [`${P} is software for running a contracting business: customers, quotes, schedules, jobs, invoices and reports. Which features you have depends on your order. We add, change and sometimes retire features. If we retire one you pay for, we will tell you first. The software belongs to ${P}, and you may use it while you subscribe.`] },
    { title: '3. Your account', body: ['You decide who gets a login and what each person can see. Keep logins private and turn off people who leave. You are responsible for what is done under your logins. Tell us right away if you think someone got in who should not have.'] },
    { title: '4. AI features', body: ['Some features use AI to save time on drafts and summaries. AI can make mistakes, so give each draft a quick look before you use it. You can also connect your own AI app. It sees only what your login is allowed to see, and a change it prepares is made only after a person approves it. That app’s own terms cover what it does with the information you send it.', 'We may use records of how AI features are used to make them better, but not your customer names, notes or prices. The Privacy Policy explains how.'] },
    { title: '5. Quotes, contracts and signatures', body: ['You can send documents for online approval and signature. The wording is yours, including any notice your state requires. We provide the tool, not legal advice.'] },
    { title: '6. Pay calculations', body: ['The CRM can work out hours, commissions and pay from what you enter. You are the employer. Check the numbers before you pay anyone. Taxes, wage rules and filings are your responsibility.'] },
    { title: '7. Measurements', body: ['Roof, yard and other measurements are estimates made from maps, aerial images and what your team draws. Confirm them before you order materials or commit to a price.'] }, // roofing-ok: the product's own terms, for every trade
    { title: '8. Payments from your customers', body: ['Online payments run through your own Stripe account, under Stripe’s terms. The money goes to you, not to us. Refunds and disputes are between you, your customer and Stripe.'] },
    { title: '9. What you pay us', body: ['Your order states the price, the setup fee and when billing starts. Subscriptions renew each month until cancelled. You can cancel any time, and service runs to the end of the month you paid for. We do not refund a month already started, or a setup fee once setup has begun. We will give you at least 30 days’ notice of a price change. If a payment is late, we will contact you before we pause the account.'] },
    {
      title: '10. What is not allowed',
      list: [
        'Breaking the law, or sending messages to people who asked you to stop',
        'Entering full card numbers, bank passwords or Social Security numbers where the CRM does not ask for them',
        'Trying to reach another company’s data, or testing our security without our written permission',
        'Copying the service to build a competing one, or reselling it without a written agreement',
      ],
    },
    { title: '11. Other services', body: ['The CRM can connect to services such as Google, Microsoft, Stripe and QuickBooks. Those companies run them under their own terms. We are not responsible when one is down or changes.'] },
    { title: '12. Support access', body: ['Our staff can enter your account only when an owner allows it, for the time the owner picks. The owner can end it at any time and can see a log of each visit.'] },
    { title: '13. Ending', body: ['You can stop at any time. We can end or pause an account that breaks these terms, puts others at risk or is not paid. Unless it is urgent, we will tell you first and give you a chance to fix it. For 30 days after the end, you can ask us for a copy of your data. We delete it when you ask, or within a year, except what the law makes us keep.'] },
    { title: '14. Provided as is', body: ['We work to keep the service up and accurate, but we provide it “as is”. To the extent the law allows, we make no promise that it will never fail or be free of errors.'] },
    { title: '15. Limits and claims', body: ['To the extent the law allows, neither side owes the other for lost profits or indirect losses. The most we can owe you is what you paid us in the 12 months before the problem.', 'If someone makes a claim against us because of what you put in the CRM or how you used it, you cover the cost of that claim.'] },
    { title: '16. Changes and law', body: ['If we change these terms in a way that matters, we will tell account owners at least 30 days ahead. North Carolina law applies, and disputes go to the courts there.'] },
    { title: '17. Contact', body: [CONTACT] },
  ],
}

export const PRIVACY: Legal = {
  title: 'Privacy Policy',
  intro: [`${COMPANY} (“${P}”, “we”) makes the CRM that contractors use to run their business. This page says what we collect, why, and who sees it.`, 'The short version: we do not sell personal information, we do not market to your customers, and we do not use customer names, notes or prices to train AI.'],
  sections: [
    { title: 'If a contractor sent you here', body: [`If you are a customer of a company that uses ${P}, that company decides what it keeps about you and why. We hold it for them. Ask that company to see, fix or delete your information. If you ask us, we will pass it on to them.`] },
    {
      title: 'What we collect',
      list: [
        { label: 'Walkthrough requests:', text: `the name, email, phone, company and business details you type into our form. We use them to contact you about ${P}.` },
        { label: 'Account details:', text: 'the name, email, phone and role of each person with a login.' },
        { label: 'What companies put in:', text: 'their customers, addresses, notes, photos, quotes, signed documents, schedules, hours, invoices and payment records.' },
        { label: 'Location:', text: 'the door knocking map uses a phone’s location while it is open, and saves where the person was when they record a door. The time clock can save location when someone taps it, never in between. For crew work links this may already be on, and the company can turn it off.' },
        { label: 'Technical records:', text: 'sign-ins, device type, internet address and errors, to keep the service safe and working.' },
      ],
      after: 'Full card and bank numbers go straight to Stripe, and we do not store them. We keep only the kind of card, its last four digits and its expiry date.',
    },
    { title: 'How we use it', body: ['We use it to run the service, support it, keep it secure, bill for it and meet the law. We do not sell personal information. We do not use companies’ customer lists for our own marketing.'] },
    {
      title: 'AI',
      body: [
        'Some features use AI to save time on drafts and summaries. For those, we send our AI provider, OpenAI, the text or picture the task needs.',
        'You can also connect your own AI app, such as Claude or ChatGPT. It receives what its user asks for, within what that user is allowed to see, and that app’s own privacy policy applies.',
        'We do not use customer names, notes, prices or information from Google accounts to train AI.',
        'To make our AI features better, we may look at how they are used across all companies: which task ran, when, what it cost and whether the draft helped. That does not include the text sent or the answers.',
        'Changes your AI app prepares, notes left with feedback and older AI chats are kept as your company’s own record. We do not use them to improve AI.',
      ],
    },
    { title: 'Google and Microsoft calendars', body: [`If you connect a calendar, we read your busy times and events so we can schedule around them, and we add, change or remove the events that the CRM creates. You can disconnect at any time. ${P}’s use of information received from Google APIs follows the Google API Services User Data Policy, including its Limited Use requirements.`] },
    {
      title: 'Who we share it with',
      list: [
        { label: 'Companies that run our service for us:', text: 'mainly Supabase (database and files), Vercel (hosting), Google (maps) and OpenAI (AI drafts). Others handle email, phone notifications, bot checks and weather. Write to us for the full list.' },
        { label: 'Services a company chooses to connect:', text: 'Stripe, QuickBooks, Google, Microsoft or a supplier.' },
        { label: 'Others only when needed:', text: 'when the law requires it, to protect someone’s safety, or to a new owner if the business is sold. A new owner must keep to this policy.' },
      ],
    },
    { title: 'Our staff', body: ['Our support staff can enter a company’s account only when its owner allows it, for the time the owner picks. Each visit is logged where the owner can see it.'] },
    { title: 'How long we keep it', body: ['We keep a company’s data while it is a customer. After it leaves, we delete the data when the company asks, or within a year, except what the law makes us keep. We keep walkthrough requests for 12 months unless you ask us to delete yours sooner.'] },
    { title: 'Security', body: ['Data is encrypted when it travels between you and us. Each company’s data is kept separate, access follows each person’s role, and owners are asked to set up two-step sign-in. If a breach ever affects you, we will tell you as the law requires.'] },
    { title: 'Cookies', body: ['We use the cookies needed to keep you signed in and remember your settings. We do not use advertising cookies.'] },
    { title: 'Your choices', body: [`You can ask us for a copy of the information we hold about you, or to fix or delete it, by writing to ${EMAIL}. Depending on your state, you may have other rights. We will not treat you differently for using them.`] },
    { title: 'Children', body: ['The service is for businesses. It is not for anyone under 18, and we do not knowingly collect information from children.'] },
    { title: 'Changes and contact', body: ['If we change this policy in a way that matters, we will tell account owners before it takes effect.', CONTACT] },
  ],
}
