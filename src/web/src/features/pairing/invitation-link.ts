const pairingCode = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

export function normalizePairingCode(value: string): string | null {
  const trimmed = value.trim();
  if (!/^[0-9a-zA-Z]{5}$/.test(trimmed)) return null;
  const code = trimmed.toUpperCase();
  return pairingCode.test(code) ? code : null;
}

export function parseInvitationUrl(value: string, expectedOrigin: string): string | null {
  if (value.length > 2048 || !/^https?:\/\//i.test(value)) return null;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x5c) return null;
  }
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
  const first = params[0];
  if (params.length !== 1 || !first || first[0] !== 'code' || !pairingCode.test(first[1]))
    return null;
  return first[1];
}
