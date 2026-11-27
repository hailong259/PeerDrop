/** Copies text to the system clipboard with brief haptic feedback when supported. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(120);
      }
      return true;
    }
  } catch {
    // clipboard write failed
  }
  return false;
}
