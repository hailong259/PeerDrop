import { getDictionary } from '../../i18n';
import { parseInvitationUrl } from './invitation-link';

export const labelKey = 'peerdrop-device-label';
export const sessionStoreKey = 'peerdrop-active-session';

export function savedLabel(): string {
  const fallback = getDictionary().app.defaultDeviceLabel;
  try {
    return localStorage.getItem(labelKey) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveDeviceLabel(value: string): void {
  try {
    localStorage.setItem(labelKey, value);
  } catch {
    // ignore storage errors
  }
}

export function readSavedSessionId(): string | null {
  try {
    return sessionStorage.getItem(sessionStoreKey);
  } catch {
    return null;
  }
}

export function writeSavedSessionId(sessionId: string): void {
  try {
    sessionStorage.setItem(sessionStoreKey, sessionId);
  } catch {
    // ignore storage errors
  }
}

export function clearSavedSessionId(): void {
  try {
    sessionStorage.removeItem(sessionStoreKey);
  } catch {
    // ignore storage errors
  }
}

export function readInitialStartupInvite(): { code: string | null } | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('code')) return null;
    return { code: parseInvitationUrl(url.href, window.location.origin) };
  } catch {
    return null;
  }
}
