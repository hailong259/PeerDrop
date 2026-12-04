import type http from 'node:http';
import type https from 'node:https';
import type net from 'node:net';
import type stream from 'node:stream';

export function proxyHeaders(request: http.IncomingMessage): http.OutgoingHttpHeaders;

export function createFrontendHandler(options: {
  root: string;
  backend: string;
  runId: string;
}): (request: http.IncomingMessage, response: http.ServerResponse) => void;

export function createFrontendUpgradeHandler(options: {
  backend: string;
}): (request: http.IncomingMessage, client: stream.Duplex, head: Buffer) => void;

export function attachFrontendServer(
  server: http.Server | https.Server,
  options: { backend: string }
): Set<net.Socket>;
