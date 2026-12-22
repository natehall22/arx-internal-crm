import { useEffect, useState } from 'react'

type CachedAISettings = {
  aiEnabled: boolean
}

const fallbackAISettings: CachedAISettings = {
  aiEnabled: false,
}

let aiSettingsCache: CachedAISettings | null = null
let aiSettingsInFlight: Promise<CachedAISettings> | null = null

async function fetchAISettings(): Promise<CachedAISettings> {
  if (aiSettingsCache) {
    return aiSettingsCache
  }

  if (!aiSettingsInFlight) {
    aiSettingsInFlight = fetch('/api/settings')
      .then(async (response) => {
        if (!response.ok) {
          aiSettingsCache = fallbackAISettings
          return fallbackAISettings
        }

        const data = await response.json()
        const resolved: CachedAISettings = {
          // The company's AI switch (aiTasks) and the person's role, as the server decides (/api/settings).
          aiEnabled: data?.profile?.aiHelpersAvailable === true,
        }

        aiSettingsCache = resolved
        return resolved
      })
      .catch(() => {
        aiSettingsCache = fallbackAISettings
        return fallbackAISettings
      })
      .finally(() => {
        aiSettingsInFlight = null
      })
  }

  return aiSettingsInFlight
}

export function useAISettings() {
  const [loading, setLoading] = useState(true)
  const [aiEnabled, setAiEnabled] = useState(false)

  useEffect(() => {
    let mounted = true

    fetchAISettings().then((settings) => {
      if (!mounted) return
      setAiEnabled(settings.aiEnabled)
      setLoading(false)
    })

    return () => {
      mounted = false
    }
  }, [])

  return { aiEnabled, loading }
}
