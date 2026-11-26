import { joinViaInvitation } from '../harness/fixtures/peer-pair';
import { test, expect } from '../harness/fixtures/local-app';
import { collectDownload } from '../harness/fixtures/native-export';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

test('paired_browsers_open_direct_datachannel', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 25000 }
  );
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 25000 }
  );
  await expect(peers.owner.getByTestId('route-badge')).toHaveText('Same-network Wi-Fi');
  await expect(peers.guest.getByTestId('route-badge')).toHaveText('Same-network Wi-Fi');
});

test('no_candidate_pair_returns_error_without_upload_fallback', async ({ app }) => {
  test.setTimeout(60000);
  app.beforePeerLoad = page =>
    page.addInitScript(() => {
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { dropCandidates: true });
      let reads = 0;
      const getStats = RTCPeerConnection.prototype.getStats;
      RTCPeerConnection.prototype.getStats = function (...args) {
        reads++;
        return getStats.apply(this, args);
      };
      Reflect.set(window, '__PEERDROP_STATS_READS__', () => reads);
    });
  const peers = await app.createPeers();
  const posts: URL[] = [];
  for (const page of [peers.owner, peers.guest])
    await expect(page.getByTestId('control-status')).toHaveAttribute('data-state', 'connected');
  for (const page of [peers.owner, peers.guest])
    page.on('request', request => {
      if (request.method() === 'POST') posts.push(new URL(request.url()));
    });
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'failed',
    { timeout: 30000 }
  );
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-reason',
    'ICE_TIMEOUT'
  );
  const unexpected = posts.filter(
    ({ origin, pathname }) =>
      origin !== app.origin ||
      !(
        pathname === '/api/actor' ||
        pathname === '/hubs/peer/negotiate' ||
        /^\/api\/(sessions|join-requests)(\/|$)/.test(pathname)
      )
  );
  expect(unexpected.map(({ origin, pathname }) => origin + pathname)).toEqual([]);
  const peerCard = peers.owner.getByRole('region', { name: 'Direct connection', exact: true });
  const details = peerCard.getByText('Error details', { exact: true });
  const information = peerCard.getByTestId('connection-diagnostics');
  await expect(details).toBeVisible();
  await expect(information).toHaveCount(0);
  await peers.owner.clock.install();
  await details.click();
  await expect(information).toBeVisible();
  const reads = () => peers.owner.evaluate(() => Reflect.get(window, '__PEERDROP_STATS_READS__')());
  await expect.poll(reads).toBeGreaterThan(0);
  const artifact = await collectDownload(
    peers.owner,
    path.join(app.artifactRoot, 'diagnostics.json'),
    () => peerCard.getByRole('button', { name: 'Download diagnostics', exact: true }).click()
  );
  const value = JSON.parse(await readFile(artifact.path, 'utf8'));
  expect(value).toMatchObject({
    stage: 'idle',
    scopeViolation: false,
    localCandidateType: null,
    remoteCandidateType: null
  });
  expect(Object.keys(value).sort()).toEqual(
    [
      'bytesQueued',
      'bytesReceived',
      'connectionDurationMs',
      'connectionState',
      'durableOffset',
      'engineBufferBytes',
      'iceState',
      'localCandidateType',
      'outstandingBytes',
      'protocol',
      'remoteCandidateType',
      'rttSeconds',
      'scopeViolation',
      'stage',
      'stageDurationMs',
      'storageWriteMs',
      'totalBytes'
    ].sort()
  );
  await details.click();
  await expect(information).toHaveCount(0);
  const atClose = await reads();
  await peers.owner.clock.fastForward(3500);
  expect(await reads()).toBe(atClose);
});

test('footer_connection_details_opens_diagnostics_directly_without_nested_error_details', async ({
  app
}) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute(
    'data-state',
    'connected',
    { timeout: 25000 }
  );

  const footer = peers.owner.locator('footer');
  const summary = footer.getByText('Connection details', { exact: true });
  const diagnostics = footer.getByTestId('connection-diagnostics');

  await expect(summary).toBeVisible();
  await expect(footer.locator('details')).toHaveCount(1);
  await expect(footer.getByText('Error details', { exact: true })).toHaveCount(0);
  await expect(diagnostics).toHaveCount(0);

  await summary.click();
  await expect(diagnostics).toBeVisible();
  await expect(footer.locator('details')).toHaveCount(1);
  await expect(footer.getByText('Error details', { exact: true })).toHaveCount(0);
  await expect(
    footer.getByRole('button', { name: 'Download diagnostics', exact: true })
  ).toBeVisible();

  await summary.click();
  await expect(diagnostics).toHaveCount(0);
});
