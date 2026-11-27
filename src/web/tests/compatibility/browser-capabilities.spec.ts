import { joinViaInvitation } from '../harness/fixtures/peer-pair';
import { test, expect } from '../harness/fixtures/local-app';

test('reports_actual_browser_capabilities_and_unsupported_state', async ({ app }, testInfo) => {
  const peers = await app.createPeers();
  const capabilities = await peers.owner.evaluate(() => ({
    secure: isSecureContext,
    rtc: typeof RTCPeerConnection === 'function',
    opfs: typeof navigator.storage?.getDirectory === 'function',
    indexedDb: typeof indexedDB !== 'undefined',
    nativeSavePicker: typeof Reflect.get(window, 'showSaveFilePicker') === 'function',
    userAgent: navigator.userAgent
  }));
  expect(capabilities.secure).toBe(true);
  expect(capabilities.opfs).toBe(true);
  expect(capabilities.indexedDb).toBe(true);
  if (!capabilities.rtc)
    await expect(peers.owner.getByTestId('capability-warning')).toContainText('WebRTC');
  else await expect(peers.owner.getByTestId('capability-warning')).toHaveCount(0);
  await peers.owner.goto(app.origin + '/tests/harness/host.html');
  await peers.owner.evaluate(async () => {
    await Reflect.get(window, 'peerDropHarness').holdLock('capability-sync-handle');
  });
  await testInfo.attach('capabilities', {
    body: JSON.stringify(
      {
        project: testInfo.project.name,
        engine: peers.ownerContext.browser()?.version(),
        ...capabilities,
        opfsSyncHandle: true,
        transferSupport: capabilities.rtc ? 'pending-functional-gate' : 'expected-unsupported'
      },
      null,
      2
    ),
    contentType: 'application/json'
  });
});

test('compatible_browser_pairs_over_real_websocket_after_approval', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  expect(peers.ownerSockets.some(url => url.startsWith('wss:') && url.includes('/hubs/peer'))).toBe(
    true
  );
});
test('missing_camera_explains_scan_via_external_app', async ({ app }) => {
  const { guest } = await app.createPeers();
  await guest.evaluate(() =>
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  );
  await guest.getByRole('button', { name: 'Scan QR with camera' }).click();
  await expect(guest.getByRole('alert')).toHaveAttribute('data-error-code', 'CAMERA_UNAVAILABLE');
  await expect(guest.getByRole('alert')).toContainText('camera app');
});
