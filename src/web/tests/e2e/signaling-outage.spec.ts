import { test, expect } from '../harness/fixtures/local-app';
import type { LocalApp } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  storedFile,
  observeNativeSends
} from '../harness/fixtures/ui-transfer';
async function stalled(app: LocalApp, withQueuedFile = false) {
  app.beforePeerLoad = async page => {
    await observeNativeSends(page);
    await page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'outage.bin');
  const peers = await pairUi(app);
  if (withQueuedFile) {
    const queued = await createFileFixture(app.artifactRoot, 17, 'queued-before-restart.bin');
    await peers.owner
      .getByLabel('Choose files to send', { exact: true })
      .setInputFiles([fixture.path, queued.path]);
    await peers.owner.getByTestId('send-batch').click();
  } else await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );
  return { peers, fixture };
}
test('backend_restart_keeps_current_file_and_both_progress_views_running', async ({ app }) => {
  test.setTimeout(90000);
  const { peers, fixture } = await stalled(app, true);
  const frontendPid = app.frontend.pid;
  await app.backend.restart();
  expect(app.frontend.pid).toBe(frontendPid);
  for (const page of [peers.owner, peers.guest])
    await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state', 'connected');
  expect(
    await peers.owner.evaluate(
      () => Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].readyState
    )
  ).toBe('open');
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
  for (const page of [peers.owner, peers.guest])
    await expect
      .poll(() => page.getByTestId('transfer-counters').getAttribute('data-durable').then(Number))
      .toBeGreaterThan(1048576);
  for (const page of [peers.owner, peers.guest])
    await expect(page.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'stopped');
  await expect(peers.owner.locator('.compact-batch-list .batch-item-state')).toHaveText([
    'Sent',
    'Queued'
  ]);
  await expect(peers.guest.locator('.compact-batch-list .batch-item-state')).toHaveText([
    'Saved',
    'Queued'
  ]);
  expect(await storedFile(peers.guestContext, app.origin, 'outage.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
  expect(await storedFile(peers.guestContext, app.origin, 'queued-before-restart.bin')).toBeNull();
  await expect(
    peers.owner.getByRole('button', { name: 'Resume batch queue', exact: true })
  ).toBeDisabled();
  await expect(peers.owner.getByTestId('send-batch')).toHaveCount(0);
  for (const page of [peers.owner, peers.guest])
    await page.getByRole('button', { name: 'Start new pairing session', exact: true }).click();
  await pairUi(app, peers);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveCount(0);
  expect(await storedFile(peers.guestContext, app.origin, 'queued-before-restart.bin')).toBeNull();
  const next = await createFileFixture(app.artifactRoot, 17, 'fresh.bin');
  await chooseAndOffer(peers.owner, next.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'fresh.bin')).toEqual({
    stage: 'saved',
    size: next.size,
    hash: next.sha256
  });
});
test('restored_signaling_with_missing_session_does_not_interrupt_channel', async ({ app }) => {
  const { peers, fixture } = await stalled(app);
  await app.backend.restart();
  for (const page of [peers.owner, peers.guest]) {
    await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state', 'connected');
    await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  }
  await expect(
    peers.owner.getByRole('button', { name: 'Start new pairing session', exact: true })
  ).toBeDisabled();
  expect(
    await peers.owner.evaluate(
      () => Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].readyState
    )
  ).toBe('open');
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'outage.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
});
test('local_cancel_closes_native_channel_while_backend_is_down_and_keeps_partial', async ({
  app
}) => {
  const { peers } = await stalled(app);
  await app.backend.stop();
  await expect(peers.owner.getByTestId('control-status')).not.toHaveAttribute(
    'data-state',
    'connected'
  );
  await peers.owner.getByRole('button', { name: 'Cancel', exact: true }).click();
  await peers.owner.getByRole('button', { name: 'Stop & keep partial', exact: true }).click();
  await expect(peers.owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'cancelled');
  await expect
    .poll(() =>
      peers.owner.evaluate(
        () => Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].readyState
      )
    )
    .toBe('closed');
  await expect(peers.guest.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'cancelled');
  await peers.guest.getByRole('button', { name: 'Start new transfer', exact: true }).click();
  await expect(peers.guest.getByTestId('resume-record')).toBeVisible();
});
for (const mode of ['session', 'credential'] as const)
  test(`${mode}_expiry_keeps_approved_current_file_running`, async ({ app }) => {
    test.setTimeout(75000);
    const { peers, fixture } = await stalled(app);
    await app.backend.advanceClock(mode === 'session' ? 7260 : 90000);
    for (const page of [peers.owner, peers.guest])
      await expect(page.getByTestId('control-status')).not.toHaveAttribute(
        'data-state',
        'connected',
        { timeout: 30000 }
      );
    expect(
      await peers.owner.evaluate(
        () => Reflect.get(window, '__PEERDROP_OBSERVED__').channels[0].readyState
      )
    ).toBe('open');
    await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
    await Promise.all([peers.owner, peers.guest].map(expectVerified));
    expect(await storedFile(peers.guestContext, app.origin, 'outage.bin')).toEqual({
      stage: 'saved',
      size: fixture.size,
      hash: fixture.sha256
    });
    await peers.owner.getByRole('button', { name: 'Start new transfer', exact: true }).click();
    await peers.owner
      .getByLabel('Choose files to send', { exact: true })
      .setInputFiles(fixture.path);
    await expect(peers.owner.getByTestId('send-batch')).toBeDisabled();
  });
