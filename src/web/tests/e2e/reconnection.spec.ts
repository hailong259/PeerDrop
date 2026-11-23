import {test, expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi, chooseAndOffer, acceptBatch, expectVerified, chooseSandboxDirectory, storedFile} from '../harness/fixtures/ui-transfer';

test('guest_reload_automatically_reconnects_and_completes_transfer', async ({app}) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);

  // Both start in connected state
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');

  // Guest reloads the page (simulating F5)
  await peers.guest.reload();

  // Guest restores paired state from session cookie and reconnects WebRTC
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {timeout: 15000});
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {timeout: 20000});
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {timeout: 20000});

  // Transfer a file across the reconnected session
  await chooseSandboxDirectory(peers.guest);
  const fixture = await createFileFixture(app.artifactRoot, 1048576, 'reconnected.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
});

test('owner_reload_multiple_times_automatically_reconnects_and_transfers', async ({app}) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);

  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');

  // Reload owner multiple times in a row (simulating multiple F5 presses on host)
  for (let i = 0; i < 3; i++) {
    await peers.owner.reload();
    await expect(peers.owner.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {timeout: 15000});
    await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {timeout: 20000});
    await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {timeout: 20000});
  }

  // Transfer a file across the reconnected session
  await chooseSandboxDirectory(peers.guest);
  const fixture = await createFileFixture(app.artifactRoot, 1048576, 'owner-reconnected.bin');
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
});

test('pending_file_selection_persists_when_peer_reconnects_signaling', async ({app}) => {
  test.setTimeout(60000);
  const peers = await pairUi(app);
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');

  // Select a 15MB file on owner (into pendingFiles list)
  const fixture = await createFileFixture(app.artifactRoot, 15 * 1048576, 'large-pending.bin');
  const picker = peers.owner.getByLabel('Chọn file gửi', {exact: true});
  await picker.setInputFiles(fixture.path);
  await expect(peers.owner.getByText('large-pending.bin')).toBeVisible();

  // Guest reloads (triggers guest re-observe on server -> server sends SessionChanged to owner)
  await peers.guest.reload();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {timeout: 15000});
  await expect(peers.guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {timeout: 20000});

  // Owner must NOT have cleared its pending file!
  await expect(peers.owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected');
  await expect(peers.owner.getByText('large-pending.bin')).toBeVisible();
  await expect(peers.owner.getByRole('button', {name: 'Gửi 1 file', exact: true})).toBeEnabled();

  // Send the file and verify transfer succeeds
  await chooseSandboxDirectory(peers.guest);
  await peers.owner.getByRole('button', {name: 'Gửi 1 file', exact: true}).click();
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'large-pending.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});



