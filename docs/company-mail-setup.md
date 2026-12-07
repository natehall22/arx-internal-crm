# Company mail setup (Resend)

**Deploy order:** apply `supabase/migrations/202612070030_company_mail_setting.sql` before deploying the code; the guard trigger is what stops other companies writing settings.mail at the database (the app refuses it in `mergeOrgSettings`).

Every company's email can go out through Resend. Other companies send from our product domain (`no-reply@<sending domain>`). The original company (ARX) keeps its own From (`info@arxroofing.com`) and moves to Resend only when its setting is switched on. Until the steps below are done, nothing changes (a warning is logged once).

## 1. Resend account and the product domain
- Sign up at resend.com (use a company-owned login).
- Domains, then Add Domain. Use a sending subdomain such as `mail.<our product domain>` (keeps it apart from normal mail on the main domain).
- Add the records Resend shows at the DNS host, exactly as shown:
  - SPF: a TXT (and an MX for bounces) on the `send` host
  - DKIM: a TXT named like `resend._domainkey`
- Click Verify. It can take a few minutes up to a few hours.
- DMARC (suggested, one TXT record): host `_dmarc.<sending domain>`, value `v=DMARC1; p=none; rua=mailto:<an inbox you read>`. Start with `p=none`, move to `quarantine` after a couple of weeks of clean reports.

## 2. API key
- Resend, API Keys, Create API Key, permission "Sending access", domain **All domains** (ARX's domain is added below; a key limited to one domain refuses the other).
- Vercel, the project, Settings, Environment Variables, Production:
  - `RESEND_API_KEY` = the key
  - `COMPANY_MAIL_FROM_DOMAIN` = the verified sending domain (e.g. `mail.<our product domain>`, no `@`)
- Redeploy (env changes only apply to new deployments).

## 3. Bounce and complaint webhook (needed before ARX moves)
- Resend, Webhooks, Add Endpoint: `https://<the app's address>/api/webhooks/resend`, events `email.bounced` and `email.complained`.
- Copy the endpoint's Signing Secret (starts with `whsec_`).
- Vercel, Production: `RESEND_WEBHOOK_SECRET` = that secret. Redeploy.
- Until it is set the endpoint answers 503 and reads nothing. Over SMTP a bad address was caught at send time; through Resend it only arrives here, so this is what keeps bounced customers off the automatic emails.

## 4. Test another company
- Sign in as a non-ARX company. Settings, Company settings: make sure Company name and Company email are filled in (replies go to that email).
- Send something to your own inbox (e.g. a password reset or a customer message to a test contact).
- In Gmail open the message, Show original: SPF, DKIM and DMARC should all say PASS, From should read `"<Company name>" <no-reply@<sending domain>>`, and Reply should go to the company email.
- Resend dashboard, Emails: listed as Delivered. Send an invoice or a signed contract once too (PDF attachments).

## 5. Move ARX (the original company) onto Resend
1. **Baseline first.** Open a recent ARX invoice email and a recent inspection report email in Gmail, Show original. Write down the From line exactly and the SPF / DKIM / DMARC results.
2. **Add arxroofing.com in Resend** (Domains, Add Domain, `arxroofing.com` — the root domain, not a subdomain, or the From would change). Add the records it shows at the arxroofing.com DNS host:
   - DKIM TXT `resend._domainkey` (arxroofing.com)
   - MX and SPF TXT on the `send` host (`send.arxroofing.com`)
   - Do NOT change the root MX or the root SPF: Google Workspace mail keeps working as is.
3. If arxroofing.com has no DMARC record yet, add TXT `_dmarc.arxroofing.com` = `v=DMARC1; p=none; rua=mailto:<an inbox you read>`.
4. Click Verify; wait until it says Verified. Make sure the API key is "All domains" (step 2) and the webhook (step 3) is live.
5. Check the Resend plan covers ARX's volume.
6. Apply the database migration `supabase/migrations/202612070030_company_mail_setting.sql` (guard + switch functions; it changes no company by itself).
7. Switch ARX on, in the Supabase SQL editor:
   - Look: `SELECT * FROM release_backups.company_mail_setting('9089d4ad-f46c-405b-9798-6751d45a7051', 'preview', 'resend', 'arxroofing.com');`
   - Apply: `SELECT * FROM release_backups.company_mail_setting('9089d4ad-f46c-405b-9798-6751d45a7051', 'apply', 'resend', 'arxroofing.com');`
8. Send one invoice and one inspection report to your own inbox. Show original: the From must match step 1 exactly, DKIM `d=arxroofing.com` PASS, DMARC PASS. The Resend dashboard lists both as Delivered.
9. **Way back (one step):** `SELECT * FROM release_backups.undo_company_mail_setting('9089d4ad-f46c-405b-9798-6751d45a7051');` — undoes ARX's newest switch only; ARX is on the Gmail login again on the next email.

## Notes
- Mail with no company (trial signup, the public marketing forms) stays on the Gmail login.
- Emails sent through Resend are not saved in the Gmail Sent folder. The Resend dashboard (Emails) is the record.
- With both env vars set, if a company's row can't be read the email fails (and is reported) instead of going out from ARX's mailbox.
- Demo companies and support sessions never send, either way.
- Remove `RESEND_API_KEY` or `COMPANY_MAIL_FROM_DOMAIN` to send every company the old way immediately.
