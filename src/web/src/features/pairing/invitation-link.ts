const pairingCode = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

export function normalizePairingCode(value: string): string | null {
  const trimmed = value.trim();
  if (!/^[0-9a-zA-Z]{5}$/.test(trimmed)) return null;
  const code = trimmed.toUpperCase();
  return pairingCode.test(code) ? code : null;
}

export function parseInvitationUrl(value: string, expectedOrigin: string): string | null {
  if (value.length > 2048 || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\\]/.test(value))
    return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.origin !== expectedOrigin ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.hash
  )
    return null;
  const params = [...url.searchParams];
  if (params.length !== 1 || params[0][0] !== 'code' || !pairingCode.test(params[0][1]))
    return null;
  return params[0][1];
}
