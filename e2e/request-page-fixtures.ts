import type { ConnectWebsite } from '../lib/connect-website'
import type { RequestCompany } from '../lib/request-page'

/** Made-up companies. The long one has no logo, no phone color and long service names. */
export const REQUEST_LAWN: RequestCompany = { name: 'Green Acres Lawn Care', phone: '(850) 555-0100', hasLogo: false, logoVersion: null, color: '#2f6b3c', services: ['Weekly mowing', 'Mulch and beds', 'Hedges and trees', 'Something else'], privacyUrl: 'https://greenacres.example.test/privacy' }
export const REQUEST_LONG: RequestCompany = { name: 'Bartholomew & Hollingsworth Property Maintenance and Restoration', phone: '(850) 555-0144', hasLogo: false, logoVersion: null, color: '', services: ['Whole-property spring clean-up with hauling and disposal of everything on the lot'] }

const url = 'https://greenacres.example.test/request'
const link = (from: string, label: string, requests = 0) => ({ from, label, url: `${url}?from=${from}`, requests })
export const CONNECT_ON: ConnectWebsite = {
  page: {
    url, on: true, sourceId: 'src-page', dailyCap: 50, services: ['Weekly mowing', 'Mulch and beds'],
    links: [link('google', 'Google Business', 14), link('facebook', 'Facebook', 3), link('website', 'Your website', 22), link('qr', 'QR code'), link('yard-sign', 'Yard sign', 1)],
    buttonHtml: `<a href="${url}?from=website" style="display:inline-block;padding:14px 26px;border-radius:10px;background:#2f6b3c;color:#ffffff;font-size:17px;font-weight:700;text-decoration:none">Send us a request</a>`,
    status: { state: 'working', words: 'Working. Last lead Dec 29' },
  },
  doors: [
    { id: 'd1', name: 'Website contact form on the spring clean-up landing page', status: { state: 'turning_away', words: 'Turning leads away since Nov 7 (12 tries)', why: 'Your website still uses an old link that was replaced or deleted.', fix: 'Put the new link or form code on your website.' }, canTest: true },
    { id: 'd2', name: 'Zapier', status: { state: 'working', words: 'Working. Last lead Dec 3', note: 'Too few leads so far for us to notice if it goes quiet. We still tell you if leads are turned away.' }, canTest: true },
    { id: 'd3', name: 'Facebook ads', status: { state: 'quiet', words: 'Quiet. Last lead Dec 2', why: 'The longest wait before was 9 days; now it is 28. It may be a slow time, or the form may be broken.', fix: 'Fill in the form on your website once to check.' }, canTest: true },
    { id: 'd4', name: 'Home show', status: { state: 'never', words: 'Never used' }, canTest: true },
    { id: 'd5', name: 'Old site', status: { state: 'off', words: 'Off. Last lead Jun 4' }, canTest: false },
  ],
  others: [],
  hasTrouble: true,
  people: [
    { id: 'p1', details: { name: 'Dana Whitfield', phone: '(850) 555-0171', email: 'dana.whitfield.with.a.long.address@example.test', address: '214 Magnolia Bend, Freeport', service_requested: 'Mulch and beds', message: 'Two beds in front. Could you come Friday?' }, day: 'Dec 28', tries: 3, door: 'Website contact form on the spring clean-up landing page', why: 'Your website still uses an old link that was replaced or deleted.' },
    { id: 'p2', details: { name: 'Marcus Bell', phone: '(850) 555-0188' }, day: 'Dec 19', tries: 1, door: 'Website contact form on the spring clean-up landing page', why: 'Your website still uses an old link that was replaced or deleted.' },
  ],
  morePeople: 0,
  notEveryone: 'So many requests were turned away around Dec 28 that we could not keep every person’s details. This list is not everyone. It is usually spam, but check that your website form works.',
  asOf: '2026-12-30T15:00:00Z',
  counting: true,
}
export const CONNECT_OFF: ConnectWebsite = { ...CONNECT_ON, page: { ...CONNECT_ON.page, on: false, sourceId: null, status: null, links: [], services: [] }, doors: [], hasTrouble: false, people: [], notEveryone: null }
