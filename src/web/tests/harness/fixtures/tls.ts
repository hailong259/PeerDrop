import fs from 'node:fs/promises';
export async function requireTls() {
  const certificate = process.env.PEERDROP_CERT_PEM;
  const key = process.env.PEERDROP_KEY_PEM;
  if (!certificate || !key || !process.env.NODE_EXTRA_CA_CERTS)
    throw new Error('Isolated trusted TLS fixture is required');
  await Promise.all([fs.access(certificate), fs.access(key)]);
  return { certificate, key };
}
