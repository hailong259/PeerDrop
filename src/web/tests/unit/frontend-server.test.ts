import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  attachFrontendServer,
  createFrontendHandler,
  createFrontendUpgradeHandler,
  proxyHeaders
} from '../harness/fixtures/frontend-server.mjs';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {});
  }
});

describe('frontend-server harness proxy', () => {
  it('omits undefined forwarded headers when client socket or host is missing and strips stale values', () => {
    const reqWithoutSocket = {
      headers: {
        accept: '*/*',
        'x-forwarded-for': undefined,
        'x-forwarded-host': 'stale.example'
      },
      socket: undefined
    } as unknown as http.IncomingMessage;

    const headers = proxyHeaders(reqWithoutSocket);
    expect(headers['x-forwarded-proto']).toBe('https');
    expect('x-forwarded-for' in headers).toBe(false);
    expect('x-forwarded-host' in headers).toBe(false);

    // Ensure Node ClientRequest does not throw ERR_HTTP_INVALID_HEADER_VALUE
    const req = http.request('http://127.0.0.1:1/api/actor', { method: 'POST', headers });
    req.on('error', () => {});
    req.destroy();
  });

  it('forwards host and remoteAddress when present', () => {
    const req = {
      headers: { host: 'localhost:46100', 'x-forwarded-port': '443' },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;

    const headers = proxyHeaders(req);
    expect(headers).toMatchObject({
      host: 'localhost:46100',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'localhost:46100',
      'x-forwarded-for': '127.0.0.1'
    });
    expect('x-forwarded-port' in headers).toBe(false);
  });

  it('handles destroyed sockets, mid-flight aborts, 502s, static null bytes, and upgrade errors without crashing', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'peerdrop-fe-proxy-'));
    cleanups.push(() => fs.rm(tempRoot, { recursive: true, force: true }));
    await fs.writeFile(path.join(tempRoot, 'index.html'), '<html>ok</html>');

    const observedRequests: Array<{ url?: string; headers: http.IncomingHttpHeaders }> = [];
    let holdResponseStream: ((res: http.ServerResponse) => void) | undefined;
    const backend = http.createServer((req, res) => {
      observedRequests.push({ url: req.url, headers: req.headers });
      if (req.url === '/api/slow-body') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('part1');
        holdResponseStream = () => res.destroy(new Error('backend reset'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    backend.on('upgrade', (req, socket) => {
      if (req.url === '/hubs/peer-reject') {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
      );
      socket.pipe(socket);
    });
    await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>(resolve => backend.close(() => resolve())));
    const backendPort = (backend.address() as { port: number }).port;

    const handler = createFrontendHandler({
      root: tempRoot,
      backend: `http://127.0.0.1:${backendPort}`,
      runId: 'test-run'
    });
    const frontend = http.createServer(handler);
    attachFrontendServer(frontend, { backend: `http://127.0.0.1:${backendPort}` });
    await new Promise<void>(resolve => frontend.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>(resolve => frontend.close(() => resolve())));
    const frontendPort = (frontend.address() as { port: number }).port;

    // 1. Socket already destroyed before entering handler (with request.destroyed still false)
    const destroyedSocket = {
      destroyed: true,
      remoteAddress: undefined
    } as unknown as http.IncomingMessage['socket'];
    const fakeReq = new http.IncomingMessage(destroyedSocket);
    fakeReq.url = '/api/ignored';
    fakeReq.method = 'POST';
    let fakeResDestroyed = false;
    const fakeRes = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      destroy() {
        fakeResDestroyed = true;
      },
      writeHead() {
        return fakeRes;
      },
      end() {},
      on() {
        return fakeRes;
      },
      once() {
        return fakeRes;
      },
      emit() {
        return false;
      }
    } as unknown as http.ServerResponse;
    expect(() => handler(fakeReq, fakeRes)).not.toThrow();
    expect(fakeResDestroyed).toBe(true);
    expect(observedRequests.some(r => r.url === '/api/ignored')).toBe(false);

    // 2. Request with missing remoteAddress (remoteAddress: undefined) preserves host & omits x-forwarded-for
    const noAddrSocket = Object.assign(new PassThrough(), {
      remoteAddress: undefined
    }) as unknown as http.IncomingMessage['socket'];
    const noAddrReq = new http.IncomingMessage(noAddrSocket);
    noAddrReq.url = '/api/no-remote-addr';
    noAddrReq.method = 'POST';
    noAddrReq.headers = { host: 'localhost:46100' };
    noAddrReq.complete = true;
    noAddrReq.push(null);
    const noAddrRes = new http.ServerResponse(noAddrReq);
    noAddrRes.assignSocket(new PassThrough() as unknown as net.Socket);
    await new Promise<void>(resolve => {
      noAddrRes.on('finish', resolve);
      handler(noAddrReq, noAddrRes);
    });
    expect(noAddrRes.statusCode).toBe(200);
    const noAddrObserved = observedRequests.find(r => r.url === '/api/no-remote-addr');
    expect(noAddrObserved?.headers['x-forwarded-host']).toBe('localhost:46100');
    expect('x-forwarded-for' in (noAddrObserved?.headers ?? {})).toBe(false);

    // 3. Mid-response backend reset after headersSent destroys response instead of throwing/corrupting
    const midStreamDone = new Promise<void>(resolve => {
      const req = http.get(`http://127.0.0.1:${frontendPort}/api/slow-body`, res => {
        res.once('data', () => {
          holdResponseStream?.(res as unknown as http.ServerResponse);
        });
        res.on('error', () => resolve());
        res.on('close', () => resolve());
        res.on('end', () => resolve());
      });
      req.on('error', () => resolve());
    });
    await midStreamDone;

    // 4. Real TCP socket sending partial HTTP request to proxy then aborting before completion
    await new Promise<void>(resolve => {
      const socket = net.connect(frontendPort, '127.0.0.1', () => {
        socket.write(
          'POST /api/aborted HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n'
        );
        setTimeout(() => {
          socket.destroy();
          resolve();
        }, 20);
      });
      socket.on('error', () => resolve());
    });

    // 5. Real WebSocket upgrade (101 echo) + aborted upgrade + pre-close upgrade handler check
    await new Promise<void>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${frontendPort}/hubs/peer`, {
        headers: { Connection: 'Upgrade', Upgrade: 'websocket' }
      });
      req.on('upgrade', (_res, socket) => {
        socket.on('data', chunk => {
          expect(chunk.toString()).toBe('ping');
          socket.destroy();
          resolve();
        });
        socket.write('ping');
      });
      req.on('error', reject);
    });

    const upgradeHandler = createFrontendUpgradeHandler({
      backend: `http://127.0.0.1:${backendPort}`
    });
    const fakeUpgradeReq = new http.IncomingMessage(destroyedSocket);
    fakeUpgradeReq.url = '/hubs/peer';
    fakeUpgradeReq.destroyed = true;
    let clientDestroyed = false;
    const fakeClient = {
      get destroyed() {
        return clientDestroyed;
      },
      destroy() {
        clientDestroyed = true;
      },
      on() {
        return fakeClient;
      },
      off() {
        return fakeClient;
      }
    } as unknown as Parameters<typeof upgradeHandler>[1];
    expect(() => upgradeHandler(fakeUpgradeReq, fakeClient, Buffer.alloc(0))).not.toThrow();
    expect(clientDestroyed).toBe(true);

    // 6. Static path null byte -> 400 without crashing, traversal -> 403, valid routes still serve 200
    const nullByteRes = await fetch(`http://127.0.0.1:${frontendPort}/%00`);
    expect(nullByteRes.status).toBe(400);

    const readyRes = await fetch(`http://127.0.0.1:${frontendPort}/_harness/ready`);
    expect(readyRes.status).toBe(200);
    expect(await readyRes.json()).toEqual({ service: 'PeerDropFrontend', runId: 'test-run' });

    const apiRes = await fetch(`http://127.0.0.1:${frontendPort}/api/actor`, { method: 'POST' });
    expect(apiRes.status).toBe(200);
    expect(
      observedRequests.some(
        r => r.url === '/api/actor' && r.headers['x-forwarded-proto'] === 'https'
      )
    ).toBe(true);

    // 7. Closed backend returns clean 502 when headers haven't been sent yet
    await new Promise<void>(resolve => backend.close(() => resolve()));
    const badGatewayRes = await fetch(`http://127.0.0.1:${frontendPort}/api/down`);
    expect(badGatewayRes.status).toBe(502);
  });
});
