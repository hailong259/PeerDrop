import type { LocalApp } from './local-app';
import type { PeerPair } from './peer-pair';
import { expect } from '@playwright/test';
export async function connectModulePair(app: LocalApp, existing?: PeerPair) {
  const peers = existing ?? (await app.createPeers());
  for (const page of [peers.owner, peers.guest]) {
    await expect(page.getByTestId('control-status')).toHaveAttribute('data-state', 'connected');
    await page.goto(app.origin + '/tests/harness/host.html');
    await page.evaluate(async () => {
      await Reflect.get(window, 'peerDropHarness').initControl();
    });
  }
  const created = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').control.api.create()
  );
  const request = await peers.guest.evaluate(
    async code => Reflect.get(window, 'peerDropHarness').control.api.join(code),
    created.invitation.code
  );
  const paired = await peers.owner.evaluate(
    async value =>
      Reflect.get(window, 'peerDropHarness').control.api.approve(value.sessionId, value.requestId),
    request
  );
  await peers.guest.evaluate(
    async session => Reflect.get(window, 'peerDropHarness').initConnection(session),
    paired
  );
  await peers.owner.evaluate(
    async session => Reflect.get(window, 'peerDropHarness').initConnection(session),
    paired
  );
  return peers;
}
