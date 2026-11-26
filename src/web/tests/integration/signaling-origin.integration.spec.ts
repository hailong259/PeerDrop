import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { test, expect } from '../harness/fixtures/local-app';

for (const origin of [undefined, 'https://attacker.invalid'])
  test(`websocket_upgrade_rejects_${origin ? 'foreign' : 'missing'}_origin_with_valid_cookie`, async ({
    app
  }) => {
    const peers = await app.createPeers();
    await expect(peers.owner.getByTestId('control-status')).toHaveAttribute(
      'data-state',
      'connected'
    );
    const cookie = (await peers.ownerContext.cookies())
      .map(value => `${value.name}=${value.value}`)
      .join('; ');
    const status = await new Promise<number>((resolve, reject) => {
      const request = https.request(
        app.origin + '/hubs/peer',
        {
          headers: {
            Cookie: cookie,
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
            ...(origin ? { Origin: origin } : {})
          }
        },
        response => {
          response.resume();
          resolve(response.statusCode ?? 0);
        }
      );
      request.on('upgrade', (response, socket) => {
        socket.destroy();
        resolve(response.statusCode ?? 0);
      });
      request.on('error', reject);
      request.setTimeout(5000, () => request.destroy(new Error('Upgrade timeout')));
      request.end();
    });
    expect(status).toBe(403);
  });
