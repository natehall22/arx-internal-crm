import Harness from '../page'

// Same screens, with a message id in the path so useParams() carries it (the Customer File's /n/<id> deep link).
export default function HarnessMessage({ params }: { params: { screen: string; messageId: string } }) {
  return <Harness params={{ screen: params.screen }} />
}
