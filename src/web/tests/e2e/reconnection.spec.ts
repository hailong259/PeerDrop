import {test, expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi, chooseAndOffer, acceptBatch, expectVerified, chooseSandboxDirectory} from '../harness/fixtures/ui-transfer';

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
