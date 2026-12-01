import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { TLSSocket } from 'node:tls';
const backend = () => process.env.PEERDROP_BACKEND_URL || 'http://127.0.0.1:5080';
function developmentTls() {
  const cert = process.env.PEERDROP_CERT_PEM;
  const key = process.env.PEERDROP_KEY_PEM;
  if (!cert && !key) return undefined;
  if (!cert || !key)
    throw new Error('Supply both PEERDROP_CERT_PEM and PEERDROP_KEY_PEM for HTTPS.');
  return { cert: fs.readFileSync(cert), key: fs.readFileSync(key) };
}
export default defineConfig(({ command, mode }) => {
  const harnessDir =
    mode === 'test'
      ? path.resolve(import.meta.dirname, 'tests/harness')
      : path.resolve(import.meta.dirname, 'src/app/test-boundary-stubs.ts');
  const alias: Record<string, string> =
    mode === 'test'
      ? { '@test-harness': harnessDir }
      : {
          '@test-harness/app-storage-boundary': harnessDir,
          '@test-harness/app-qr-frame-boundary': harnessDir,
          '@test-harness/app-directory-picker-boundary': harnessDir
        };

  return {
    plugins: [react()],
    resolve: { alias },
    build:
      mode === 'test'
        ? {
            outDir: '../../test-artifacts/web',
            emptyOutDir: true,
            rollupOptions: { input: { app: 'index.html', harness: 'tests/harness/host.html' } }
          }
        : undefined,
    server:
      command === 'serve'
        ? {
            https: developmentTls(),
            proxy: {
              '/api': { target: backend(), xfwd: true },
              '/health': { target: backend(), xfwd: true },
              '/hubs': {
                target: backend(),
                xfwd: true,
                ws: true,
                configure(proxy) {
                  // The upstream upgrade is an HTTP request. Vite otherwise sends ws/wss in this header.
                  proxy.on('proxyReqWs', (request, incoming) => {
                    request.setHeader(
                      'X-Forwarded-Proto',
                      incoming.socket instanceof TLSSocket ? 'https' : 'http'
                    );
                  });
                }
              }
            }
          }
        : undefined
  };
});
