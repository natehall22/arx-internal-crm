/** Provider registry. A new provider = its own file here + one line below. */
import { openAiProvider } from '@/lib/ai/providers/openai'
import type { AiProvider, AiProviderName } from '@/lib/ai/providers/types'

const PROVIDERS: Record<AiProviderName, AiProvider> = {
  openai: openAiProvider,
}

export function getAiProvider(name: AiProviderName): AiProvider {
  return PROVIDERS[name]
}
