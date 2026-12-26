import FrontPage from '@/components/landing/front/FrontPage'

/** Preview of the proposed front page. The dev-harness layout answers 404 in production. ?v=b = the house version. */
export default function FrontPreview({ searchParams }: { searchParams: { v?: string } }) {
  return <FrontPage variant={searchParams.v === 'b' ? 'house' : 'calm'} />
}
