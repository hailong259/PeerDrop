import { test, expect } from '../harness/fixtures/local-app';
import { connectModulePair } from '../harness/fixtures/module-connection';

test('native_channel_or_explicit_missing_capability', async ({ app }, testInfo) => {
  const peers = await app.createPeers();
  const rtc = await peers.owner.evaluate(() => typeof RTCPeerConnection === 'function');
  if (!rtc) {
    await expect(peers.owner.getByTestId('capability-warning')).toContainText('WebRTC');
    await testInfo.attach('rtc-scope', {
      body: 'expected-unsupported: RTCPeerConnection is absent',
      contentType: 'text/plain'
    });
    return;
  }
  await connectModulePair(app, peers);
  await Promise.all(
    [peers.owner, peers.guest].map(page =>
      page.waitForFunction(
        () => ['connected', 'failed'].includes(Reflect.get(window, 'peerDropHarness').rtc.state),
        undefined,
        { timeout: 25000 }
      )
    )
  );
  const snapshots = [];
  for (const [name, page] of [
    ['owner', peers.owner],
    ['guest', peers.guest]
  ] as const) {
    const diagnostics = await page.evaluate(async () =>
      Reflect.get(window, 'peerDropHarness').connectionInfo()
    );
    await testInfo.attach(`${name}-rtc-diagnostics`, {
      body: JSON.stringify(diagnostics, null, 2),
      contentType: 'application/json'
    });
    snapshots.push(diagnostics);
  }
  for (const diagnostics of snapshots)
    expect(diagnostics.state, JSON.stringify(diagnostics)).toBe('connected');
  await peers.owner.evaluate(() =>
    Reflect.get(window, 'peerDropHarness').rtc.channel.send('native-compatibility-probe')
  );
  await expect
    .poll(() => peers.guest.evaluate(() => Reflect.get(window, 'peerDropHarness').rtc.received))
    .toEqual(['native-compatibility-probe']);
  const info = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').connectionInfo()
  );
  expect(info.ordered).toBe(true);
  expect(info.reliable).toBe(true);
  expect(info.localType).not.toBe('relay');
  expect(info.remoteType).not.toBe('relay');
  await testInfo.attach('native-channel', {
    body: JSON.stringify({ engine: peers.ownerContext.browser()?.version(), ...info }, null, 2),
    contentType: 'application/json'
  });
});
