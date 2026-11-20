const IN_APP_BROWSER_REGEX = /Zalo|FBAN|FBAV|FB_IAB|\bLine\/|Instagram|; wv\)/i;

export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP_BROWSER_REGEX.test(userAgent);
}

export function isCurrentInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isInAppBrowser(navigator.userAgent);
}
