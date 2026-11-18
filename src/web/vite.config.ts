import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
export default defineConfig(({command,mode}) => ({
  plugins:[react()],
  build: mode === 'test' ? {outDir:'../../test-artifacts/web',emptyOutDir:true,rollupOptions:{input:{app:'index.html',harness:'tests/harness/host.html'}}} : undefined,
  server: command==='serve' ? {
    https:{cert:fs.readFileSync(process.env.PEERDROP_CERT_PEM || '../../.certs/localhost.crt'),key:fs.readFileSync(process.env.PEERDROP_KEY_PEM || '../../.certs/localhost.key')},
    proxy:{'/api':{target:process.env.PEERDROP_BACKEND_URL || 'http://127.0.0.1:5080',xfwd:true},'/hubs':{target:process.env.PEERDROP_BACKEND_URL || 'http://127.0.0.1:5080',xfwd:true,ws:true},'/health':{target:process.env.PEERDROP_BACKEND_URL || 'http://127.0.0.1:5080',xfwd:true}}
  } : undefined
}));
