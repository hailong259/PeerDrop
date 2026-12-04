import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

export function proxyHeaders(request) {
  const host = request.headers?.host;
  const headers = {
    ...request.headers,
    'x-forwarded-proto': 'https'
  };
  if (host) {
    headers['x-forwarded-host'] = host;
  } else {
    delete headers['x-forwarded-host'];
  }
  const remoteAddress = request.socket?.remoteAddress;
  if (remoteAddress) {
    headers['x-forwarded-for'] = remoteAddress;
  } else {
    delete headers['x-forwarded-for'];
  }
  delete headers['x-forwarded-port'];
  return headers;
}

export function createFrontendHandler({ root, backend, runId }) {
  return (request, response) => {
    let url;
    try {
      url = new URL(request.url ?? '/', 'https://localhost');
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (url.pathname === '/_harness/ready') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ service: 'PeerDropFrontend', runId }));
      return;
    }
    if (/^\/(api|hubs|health)(\/|$)/.test(url.pathname)) {
      if (request.destroyed || request.socket?.destroyed) {
        response.destroy();
        return;
      }
      const upstream = http.request(
        new URL(request.url, backend),
        { method: request.method, headers: proxyHeaders(request) },
        result => {
          result.on('error', () => {
            if (!response.destroyed) response.destroy();
          });
          if (response.destroyed) {
            result.destroy();
            destroyUpstream();
            return;
          }
          response.writeHead(result.statusCode, result.headers);
          result.pipe(response);
        }
      );
      const destroyUpstream = () => {
        if (!upstream.destroyed) upstream.destroy();
      };
      request.on('aborted', destroyUpstream);
      request.on('error', destroyUpstream);
      response.on('close', () => {
        if (!response.writableEnded) destroyUpstream();
      });
      upstream.on('error', () => {
        if (response.destroyed || response.writableEnded) return;
        if (response.headersSent) {
          response.destroy();
          return;
        }
        response.writeHead(502).end('Backend unavailable');
      });
      request.pipe(upstream);
      return;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (decoded.includes('\0')) {
      response.writeHead(400).end();
      return;
    }
    const resolvedRoot = path.resolve(root);
    let file = path.resolve(resolvedRoot, '.' + decoded);
    if (!file.startsWith(resolvedRoot + path.sep) && file !== resolvedRoot) {
      response.writeHead(403).end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(resolvedRoot, 'index.html');
    }
    response.setHeader('Content-Type', mime[path.extname(file)] ?? 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store');
    const stream = fs.createReadStream(file);
    stream.on('error', () => response.destroy());
    response.on('close', () => {
      if (!response.writableEnded) stream.destroy();
    });
    stream.pipe(response);
  };
}

export function createFrontendUpgradeHandler({ backend }) {
  return (request, client, head) => {
    if (
      !request.url?.startsWith('/hubs/peer') ||
      request.destroyed ||
      request.socket?.destroyed ||
      client.destroyed
    ) {
      client.destroy();
      return;
    }
    const upstream = http.request(new URL(request.url, backend), {
      headers: proxyHeaders(request)
    });
    const destroyUpstream = () => {
      if (!upstream.destroyed) upstream.destroy();
    };
    request.on('aborted', destroyUpstream);
    request.on('error', destroyUpstream);
    client.on('error', destroyUpstream);
    client.on('close', destroyUpstream);
    upstream.on('upgrade', (response, socket, upstreamHead) => {
      client.off('close', destroyUpstream);
      socket.on('error', () => client.destroy());
      socket.on('close', () => client.destroy());
      client.on('error', () => socket.destroy());
      client.on('close', () => socket.destroy());
      if (client.destroyed) {
        socket.destroy();
        return;
      }
      client.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n`);
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) {
          client.write(`${name}: ${Array.isArray(value) ? value.join(', ') : value}\r\n`);
        }
      }
      client.write('\r\n');
      if (upstreamHead.length) client.write(upstreamHead);
      if (head.length) socket.write(head);
      client.pipe(socket).pipe(client);
    });
    upstream.on('response', response => {
      client.off('close', destroyUpstream);
      response.on('error', () => client.destroy());
      if (!client.destroyed) {
        client.end(`HTTP/1.1 ${response.statusCode}\r\nConnection: close\r\n\r\n`);
      }
      response.resume();
    });
    upstream.on('error', () => client.destroy());
    upstream.end();
  };
}

export function attachFrontendServer(server, { backend }) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', createFrontendUpgradeHandler({ backend }));
  return sockets;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
})();

if (isMain) {
  const [port, root, backend, runId] = process.argv.slice(2);
  const server = https.createServer(
    {
      cert: fs.readFileSync(process.env.PEERDROP_CERT_PEM),
      key: fs.readFileSync(process.env.PEERDROP_KEY_PEM)
    },
    createFrontendHandler({ root, backend, runId })
  );
  const sockets = attachFrontendServer(server, { backend });
  server.listen(Number(port), '127.0.0.1');
  process.on('SIGTERM', () => {
    for (const socket of sockets) socket.destroy();
    server.close(() => process.exit(0));
  });
}
