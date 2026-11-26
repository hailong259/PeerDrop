import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  storedFile,
  observeNativeSends
} from '../harness/fixtures/ui-transfer';

test('consent_transfer_verifies_persisted_bytes_then_allows_reverse_direction', async ({
  app
}, testInfo) => {
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'Ảnh.bin');
  const reverse = await createFileFixture(app.artifactRoot, 8193, 'reverse.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('Ảnh.bin');
  await expect(peers.owner.getByTestId('send-batch')).toHaveCount(0);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'Ảnh.bin')).toEqual({
    stage: 'saved',
    size: source.size,
    hash: source.sha256
  });
  await testInfo.attach('verified-transfer', {
    body: await peers.guest.screenshot({ fullPage: true }),
    contentType: 'image/png'
  });
  await chooseAndOffer(peers.guest, reverse.path);
  await acceptBatch(peers.owner);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.ownerContext, app.origin, 'reverse.bin')).toEqual({
    stage: 'saved',
    size: reverse.size,
    hash: reverse.sha256
  });
});
test('rejecting_consent_sends_no_data_and_creates_no_partial', async ({ app }) => {
  app.beforePeerLoad = observeNativeSends;
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await peers.guest.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(peers.owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'rejected');
  expect(
    await peers.owner.evaluate(() => Reflect.get(window, '__PEERDROP_OBSERVED__').binary)
  ).toBe(0);
  expect(await storedFile(peers.guestContext, app.origin, 'fixture.bin')).toBeNull();
});

test('transfer_file_greater_than_10mb_completes_and_verifies', async ({ app }) => {
  const size = 15 * 1048576; // 15MB
  const source = await createFileFixture(app.artifactRoot, size, 'large-file.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('large-file.bin');
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'large-file.bin')).toEqual({
    stage: 'saved',
    size: source.size,
    hash: source.sha256
  });
});
