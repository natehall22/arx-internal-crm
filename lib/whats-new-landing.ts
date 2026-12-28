/**
 * Sign-in with no page asked for goes to `SIGN_IN_PATH`. Today then sends a person with a new feature they can use to
 * /whats-new, once (opening it sets the seen cookie). Anything slow or broken = stay on Today.
 */
export const SIGN_IN_PARAM = 'signin'
export const SIGN_IN_PATH = `/today?from=${SIGN_IN_PARAM}`
export const WHATS_NEW_LANDING_PATH = `/whats-new?from=${SIGN_IN_PARAM}`
export const LANDING_LIMIT_MS = 700

export async function shouldLandOnWhatsNew(check: () => Promise<boolean>, limitMs: number = LANDING_LIMIT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      check(),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), limitMs) }),
    ])
  } catch (e) {
    console.error('whats-new: sign-in check failed', e)
    return false
  } finally {
    clearTimeout(timer)
  }
}
