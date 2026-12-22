import { chatRetired } from '@/lib/ai/chat-retired'

export const dynamic = 'force-dynamic'

export async function GET() {
  return chatRetired()
}

export async function DELETE() {
  return chatRetired()
}
