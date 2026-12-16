'use client'

/**
 * Same screens, with a message id in the path so useParams() carries it (the Customer File's /n/<id> deep link).
 *
 * A CLIENT page on purpose. It used to be a server page that imported `../page` (a 'use client' page module) and rendered it: in a
 * production build a page module's default export is not a usable client reference from another page, so the server render threw
 * "Element type is invalid ... got: undefined" (the CI server log line) and the screen fell back to client rendering. A client
 * module importing another client module is an ordinary import.
 */
import Harness from '../page'

export default function HarnessMessage({ params }: { params: { screen: string; messageId: string } }) {
  return <Harness params={{ screen: params.screen }} />
}
