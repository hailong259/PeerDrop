import { test, expect } from '../harness/fixtures/local-app';
import { connectModulePair } from '../harness/fixtures/module-connection';

test('native_datachannel_moves_binary_bytes_with_direct_candidate_pair', async ({
  app
}, testInfo) => {
  const peers = await connectModulePair(app);
  for (const page of [peers.owner, peers.guest])
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'peerDropHarness').rtc.state), {
        timeout: 25000
      })
      .toBe('connected');
  const bytes = [0, 1, 2, 127, 128, 255];
  await peers.owner.evaluate(
    value => Reflect.get(window, 'peerDropHarness').rtc.channel.send(new Uint8Array(value).buffer),
    bytes
  );
  await expect
    .poll(() => peers.guest.evaluate(() => Reflect.get(window, 'peerDropHarness').rtc.received))
    .toEqual([bytes]);
  const info = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').connectionInfo()
  );
  expect(info.ordered).toBe(true);
  expect(info.reliable).toBe(true);
  expect(['host', 'srflx', 'prflx']).toContain(info.localType);
  expect(['host', 'srflx', 'prflx']).toContain(info.remoteType);
  expect(JSON.stringify(info.configuration.iceServers)).not.toMatch(/turns?:/i);
  await testInfo.attach('direct-channel', {
    body: JSON.stringify(info, null, 2),
    contentType: 'application/json'
  });
});
