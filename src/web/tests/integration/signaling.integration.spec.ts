import { test, expect } from '../harness/fixtures/local-app';

test('real_websocket_routes_sdp_to_approved_peer_and_denies_pending_peer', async ({ app }) => {
  const peers = await app.createPeers();
  const pending = await app.createExtraPeer('pending');
  for (const page of [peers.owner, peers.guest, pending]) {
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
  await pending.evaluate(
    async code => Reflect.get(window, 'peerDropHarness').control.api.join(code),
    created.invitation.code
  );
  const denial = await pending.evaluate(async sessionId => {
    try {
      await Reflect.get(window, 'peerDropHarness').control.signaling.observe(sessionId);
      return null;
    } catch (error) {
      return (error as { code: string }).code;
    }
  }, created.session.sessionId);
  expect(denial).toBe('NOT_A_MEMBER');
  await peers.owner.evaluate(
    async value =>
      Reflect.get(window, 'peerDropHarness').control.api.approve(value.sessionId, value.requestId),
    request
  );
  const attempt = await peers.owner.evaluate(
    async sessionId =>
      Reflect.get(window, 'peerDropHarness').control.signaling.beginAttempt(sessionId),
    created.session.sessionId
  );
  await peers.owner.evaluate(
    async value =>
      Reflect.get(window, 'peerDropHarness').control.signaling.relaySdp({
        ...value,
        type: 'offer',
        sdp: 'signaling-integration-marker'
      }),
    attempt
  );
  await expect
    .poll(() =>
      peers.guest.evaluate(() => Reflect.get(window, 'peerDropHarness').control.receivedSdp.length)
    )
    .toBe(1);
  expect(
    await pending.evaluate(() => Reflect.get(window, 'peerDropHarness').control.receivedSdp)
  ).toEqual([]);
  expect(peers.ownerSockets.some(url => url.startsWith('wss:') && url.includes('/hubs/peer'))).toBe(
    true
  );
});
