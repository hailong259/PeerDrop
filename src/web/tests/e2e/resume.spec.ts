import { test, expect } from '../harness/fixtures/local-app';
import path from 'node:path';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  storedFile,
  observeNativeSends,
  openRecovery
} from '../harness/fixtures/ui-transfer';

test('reopen_browser_then_repair_and_resume', async ({ app }, testInfo) => {
  test.setTimeout(90000);
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576);
  let peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );
  const origin = app.origin,
    oldContexts = [peers.ownerContext, peers.guestContext];
  app.beforePeerLoad = observeNativeSends;
  peers = await app.reopenPeers(peers);
  expect(peers.ownerContext).not.toBe(oldContexts[0]);
  expect(peers.guestContext).not.toBe(oldContexts[1]);
  expect(app.origin).toBe(origin);
  await openRecovery(peers.guest);
  const row = peers.guest.getByTestId('resume-record');
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('button', { name: 'Resume download', exact: true })).toHaveCount(0);
  await expect(peers.guest.getByTestId('resume-banner-region')).toContainText(
    'Pair again with the sender'
  );
  await pairUi(app, peers);
  await openRecovery(peers.guest);
  await expect(row.getByRole('button', { name: 'Resume download', exact: true })).toBeEnabled();
  await row.getByRole('button', { name: 'Resume download', exact: true }).click();
  await expect(peers.owner.getByTestId('resume-source-request')).toContainText('fixture.bin');
  const changed = await createFileFixture(
    path.join(app.artifactRoot, 'changed'),
    fixture.size,
    'fixture.bin',
    47
  );
  expect(changed.sha256).not.toBe(fixture.sha256);
  await peers.owner.getByLabel('Re-select file to resume sending').setInputFiles(changed.path);
  await expect(peers.owner.getByRole('alert')).toHaveAttribute(
    'data-error-code',
    'SOURCE_MISMATCH'
  );
  expect(
    await peers.owner.evaluate(() => Reflect.get(window, '__PEERDROP_OBSERVED__').binary)
  ).toBe(0);
  await peers.owner.getByLabel('Re-select file to resume sending').setInputFiles(fixture.path);
  await expectVerified(peers.owner);
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  expect(await storedFile(peers.guestContext, app.origin, 'fixture.bin')).toEqual({
    stage: 'saved',
    size: fixture.size,
    hash: fixture.sha256
  });
  await testInfo.attach('resume-evidence', {
    body: JSON.stringify({
      originStable: true,
      persistentProfilesRelaunched: true,
      newContexts: true,
      repaired: true,
      sameNameSizeWrongHashRejected: true,
      priorDurableOffset: 1048576,
      size: fixture.size,
      sha256: fixture.sha256
    }),
    contentType: 'application/json'
  });
  const next = await createFileFixture(app.artifactRoot, 17, 'after-resume.bin');
  await chooseAndOffer(peers.owner, next.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('after-resume.bin');
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'after-resume.bin')).toEqual({
    stage: 'saved',
    size: next.size,
    hash: next.sha256
  });
});

test('rejecting_resume_restores_fresh_sending_on_the_healthy_channel', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'declined-resume.bin');
  let peers = await pairUi(app);
  await chooseAndOffer(peers.owner, source.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );
  app.beforePeerLoad = undefined;
  peers = await app.reopenPeers(peers);
  await pairUi(app, peers);
  await openRecovery(peers.guest);
  await peers.guest
    .getByTestId('resume-record')
    .getByRole('button', { name: 'Resume download', exact: true })
    .click();
  await expect(peers.owner.getByTestId('resume-source-request')).toBeVisible();
  await peers.owner.getByRole('button', { name: 'Decline resume', exact: true }).click();
  for (const page of [peers.owner, peers.guest])
    await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'cancelled');
  const next = await createFileFixture(app.artifactRoot, 17, 'after-rejection.bin');
  await chooseAndOffer(peers.owner, next.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('after-rejection.bin');
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext, app.origin, 'after-rejection.bin')).toEqual({
    stage: 'saved',
    size: next.size,
    hash: next.sha256
  });
});
test('history_is_origin_scoped_and_deleted_journal_cannot_authorize_resume', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576);
  let peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );
  app.beforePeerLoad = observeNativeSends;
  peers = await app.reopenPeers(peers);
  await openRecovery(peers.guest);
  const row = peers.guest.getByTestId('resume-record');
  await expect(row).toHaveCount(1);
  const otherOrigin = await peers.guestContext.newPage();
  try {
    await otherOrigin.goto(app.origin.replace('localhost', '127.0.0.1'));
    await expect(otherOrigin.getByRole('heading', { name: 'PeerDrop', exact: true })).toBeVisible();
    await expect(otherOrigin.getByTestId('resume-banner-region')).toHaveCount(0);
    await expect(otherOrigin.getByTestId('resume-record')).toHaveCount(0);
  } finally {
    await otherOrigin.close();
  }
  await pairUi(app, peers);
  await openRecovery(peers.guest);
  const id = (await row.getAttribute('data-transfer-id'))!;
  const maintenance = await peers.guestContext.newPage();
  try {
    await maintenance.goto(app.origin + '/tests/harness/host.html');
    await maintenance.evaluate(async id => {
      const h = Reflect.get(window, 'peerDropHarness');
      await h.initStorage();
      await h.storage.discard(id);
    }, id);
  } finally {
    await maintenance.close();
  }
  await row.getByRole('button', { name: 'Resume download', exact: true }).click();
  await expect(peers.guest.getByRole('alert')).toHaveAttribute(
    'data-error-code',
    'PARTIAL_NOT_FOUND'
  );
  expect(
    await peers.owner.evaluate(() => Reflect.get(window, '__PEERDROP_OBSERVED__').binary)
  ).toBe(0);
});

test('two_way_resume_available_and_mobile_fallback_resume', async ({ app }) => {
  test.setTimeout(90000);
  app.beforePeerLoad = async page => {
    await page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'mobile-resume.bin');
  let peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );

  app.beforePeerLoad = undefined;
  peers = await app.reopenPeers(peers);
  await pairUi(app, peers);

  // Sender sees remote-resume-hint immediately upon pairing via RESUME_AVAILABLE
  await expect(peers.owner.getByTestId('remote-resume-hint')).toContainText('mobile-resume.bin');

  // Simulate mobile guest without directory picker
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  await peers.guest
    .getByTestId('resume-record')
    .getByRole('button', { name: 'Resume download', exact: true })
    .click();
  await expect(peers.owner.getByTestId('resume-source-request')).toContainText('mobile-resume.bin');
  // 1-tap: selecting the file automatically resumes without clicking a second button
  await peers.owner.getByLabel('Re-select file to resume sending').setInputFiles(fixture.path);

  await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute(
    'data-stage',
    /^(verified|saved)$/,
    { timeout: 30000 }
  );
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  const saved = await storedFile(peers.guestContext, app.origin, 'mobile-resume.bin');
  expect(saved).toEqual({ stage: 'export-pending', size: fixture.size, hash: fixture.sha256 });
});
