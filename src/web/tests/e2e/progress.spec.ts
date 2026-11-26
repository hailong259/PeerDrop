import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  storedFile
} from '../harness/fixtures/ui-transfer';

test('received_100_percent_is_not_durable_or_saved_and_both_peers_see_live_progress', async ({
  app
}) => {
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true })
    );
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-received',
    String(fixture.size)
  );
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable', '0');
  await expect(peers.owner.getByTestId('transfer-counters')).toHaveAttribute(
    'data-received',
    String(fixture.size)
  );
  await expect(peers.owner.getByTestId('transfer-counters')).toHaveAttribute('data-durable', '0');
  await expect(
    peers.guest.getByRole('progressbar', { name: 'Receive progress', exact: true })
  ).toHaveAttribute('value', '100');
  await expect(peers.guest.getByTestId('batch-stage')).not.toHaveAttribute('data-stage', 'done');
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'fixture.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});
test('user_can_pause_and_continue_current_file_while_native_storage_is_waiting', async ({
  app
}) => {
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true })
    );
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576);
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect
    .poll(() =>
      peers.guest.getByTestId('transfer-counters').getAttribute('data-received').then(Number)
    )
    .toBeGreaterThan(0);
  await peers.owner.getByRole('button', { name: '⏸ Pause', exact: true }).click();
  for (const page of [peers.owner, peers.guest]) {
    await expect(page.getByTestId('active-transfer-card')).toHaveAttribute('data-stage', 'paused');
    await expect(page.getByTestId('eta')).toHaveText('Paused');
  }
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
  await peers.owner.getByRole('button', { name: '▶ Resume', exact: true }).click();
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'fixture.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});
test('single_unified_progress_bar_and_inline_cancel_confirm', async ({ app }) => {
  app.beforePeerLoad = async page => {
    await page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true })
    );
  };
  const f1 = await createFileFixture(app.artifactRoot, 2 * 1048576, 'one.bin');
  const f2 = await createFileFixture(app.artifactRoot, 2 * 1048576, 'two.bin');
  const peers = await pairUi(app);

  await peers.owner
    .getByLabel('Choose files to send', { exact: true })
    .setInputFiles([f1.path, f2.path]);
  await peers.owner.getByRole('button', { name: 'Send 2 files now', exact: true }).click();
  await acceptBatch(peers.guest);

  await expect
    .poll(() =>
      peers.guest.getByTestId('transfer-counters').getAttribute('data-received').then(Number)
    )
    .toBeGreaterThan(0);
  await expect(peers.owner.locator('progress')).toHaveCount(1);
  await expect(peers.guest.locator('progress')).toHaveCount(1);

  await peers.guest.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(
    peers.guest.getByRole('button', { name: 'Stop & keep partial', exact: true })
  ).toBeVisible();
  await expect(
    peers.guest.getByRole('button', { name: 'Cancel & delete all', exact: true })
  ).toBeVisible();
  await peers.guest.getByRole('button', { name: 'Stop & keep partial', exact: true }).click();
  await expect(peers.guest.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'cancelled');
  await peers.guest.getByRole('button', { name: 'Start new transfer', exact: true }).click();
  await expect(peers.guest.getByTestId('resume-record')).toBeVisible();
});
