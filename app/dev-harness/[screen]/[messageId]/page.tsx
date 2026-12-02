import Harness from '../page' // the SERVER page: it applies the production gate (lib/dev-harness.ts) before rendering any screen

export const dynamic = 'force-dynamic'

// Same screens, with a message id in the path so useParams() carries it (the Customer File's /n/<id> deep link).
export default function HarnessMessage({ params }: { params: { screen: string; messageId: string } }) {
  return <Harness params={{ screen: params.screen }} />
}
