/** The one confirmation for an owner resetting a person's two-step sign-in (Settings → Two-step sign-in, Team profile panel). */
export function twoStepResetConfirm(name: string) {
  return {
    title: `Reset two-step sign-in for ${name}?`,
    description: 'Their authenticator app and backup codes stop working, they are signed out everywhere and emailed. Next time they sign in they set up their phone again. You need your own two-step sign-in to do this.',
    confirmLabel: 'Reset',
    destructive: true,
  }
}
