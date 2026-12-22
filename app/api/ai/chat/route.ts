import { chatRetired } from '@/lib/ai/chat-retired'

export const dynamic = 'force-dynamic'

export async function POST() {
  return chatRetired()
}

export async function GET() {
  return chatRetired()
}
