import { test, expect } from '../harness/fixtures/local-app';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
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

interface SentFrame {
  transferId: string;
  epoch: string;
  offset: number;
  length: number;
}

/** Records the header of every protocol v2 data frame the page sends (layout from `framing.ts`). */
async function recordDataFrames(page: Page) {
  await page.addInitScript(() => {
    const frames: SentFrame[] = [];
    Object.assign(window, { __PEERDROP_FRAMES__: frames });
    const hex = (buffer: ArrayBuffer, start: number) =>
      [...new Uint8Array(buffer, start, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (label, options) {
      const channel = create.call(this, label, options);
      const send = channel.send.bind(channel);
      channel.send = ((value: unknown) => {
        if (value instanceof ArrayBuffer && value.byteLength >= 64) {
          const view = new DataView(value);
          if (view.getUint32(0) === 0x50445250)
            frames.push({
              transferId: hex(value, 8),
              epoch: hex(value, 24),
              offset: view.getUint32(44) * 0x100000000 + view.getUint32(48),
              length: view.getUint32(52)
            });
        }
        send(value as string);
      }) as RTCDataChannel['send'];
      return channel;
    };
  });
}

function sentFrames(page: Page): Promise<SentFrame[]> {
  return page.evaluate(() => Reflect.get(window, '__PEERDROP_FRAMES__') as SentFrame[]);
}

async function storedRecords(context: BrowserContext, origin: string, name: string) {
  const tab = await context.newPage();
  try {
    await tab.goto(origin + '/tests/harness/host.html');
    return await tab.evaluate(async name => {
      const h = Reflect.get(window, 'peerDropHarness');
      await h.initStorage();
      const records: {
        stage: string;
        manifest: { transferId: string; name: string };
        checkpoint: { durableOffset: number };
      }[] = await h.storage.list();
      return records
        .filter(record => record.manifest.name === name)
        .map(record => ({
          transferId: record.manifest.transferId,
          stage: record.stage,
          durableOffset: record.checkpoint.durableOffset
        }));
    }, name);
  } finally {
    await tab.close();
  }
}

test('receiver_reload_mid_file_auto_resumes_same_transfer_from_checkpoint', async ({ app }) => {
  test.setTimeout(90000);
  // Stall the receiver's storage only on the first load. The test sets the session flag before
  // reloading, so the reloaded page uses the normal storage worker. The reloaded page also has no
  // directory picker, like Chrome on Android, so the resume writes to browser storage. With a
  // picker, a reloaded page has no folder handle and showDirectoryPicker needs a user gesture, so
  // that case stays a manual "Resume download".
  const releaseKey = 'peerdrop-e2e-release-stall';
  app.beforePeerLoad = async page => {
    await recordDataFrames(page);
    await page.addInitScript(key => {
      if (sessionStorage.getItem(key)) {
        Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
        Reflect.deleteProperty(window, 'showDirectoryPicker');
        return;
      }
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      });
    }, releaseKey);
  };
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576, 'reload-resume.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, fixture.path);
  await acceptBatch(peers.guest);
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
    'data-durable',
    '1048576'
  );
  const before = await sentFrames(peers.owner);
  expect(before.length).toBeGreaterThan(0);
  const transferId = before[0]!.transferId;
  const firstEpochs = new Set(before.map(frame => frame.epoch));
  expect(before.every(frame => frame.transferId === transferId)).toBe(true);

  // Reload only the receiver. The persistent context keeps OPFS and IndexedDB, and the sender tab
  // keeps the chosen File in memory.
  await peers.guest.evaluate(key => sessionStorage.setItem(key, '1'), releaseKey);
  await peers.guest.reload();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired', {
    timeout: 15000
  });

  // No click on "Resume download" or a source prompt: the receiver sends RESUME_OFFER from the
  // durable journal and the sender resumes from its cached File.
  await expect(peers.owner.locator('.auto-resumed-banner')).toBeVisible({ timeout: 20000 });
  await expect(peers.owner.getByTestId('resume-source-request')).toHaveCount(0);
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute(
    'data-stage',
    /^(verified|saved)$/,
    { timeout: 30000 }
  );

  const resumed = (await sentFrames(peers.owner)).filter(frame => !firstEpochs.has(frame.epoch));
  expect(resumed.length).toBeGreaterThan(0);
  expect(resumed.every(frame => frame.transferId === transferId)).toBe(true);
  expect(Math.min(...resumed.map(frame => frame.offset))).toBeGreaterThanOrEqual(1048576);
  expect(Math.max(...resumed.map(frame => frame.offset + frame.length))).toBe(fixture.size);

  // One journal record: the resume continued the original transfer instead of starting a new one.
  const records = await storedRecords(peers.guestContext, app.origin, 'reload-resume.bin');
  expect(records).toHaveLength(1);
  expect(records[0]!.transferId.replaceAll('-', '')).toBe(transferId);
  expect(records[0]!.durableOffset).toBe(fixture.size);
  // Browser-storage resumes end in export-pending, as in the mobile fallback test below.
  expect(await storedFile(peers.guestContext, app.origin, 'reload-resume.bin')).toEqual({
    stage: 'export-pending',
    size: fixture.size,
    hash: fixture.sha256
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
      for (let attempt = 0; attempt < 25; attempt++) {
        try {
          await h.storage.discard(id);
          return;
        } catch (error: unknown) {
          if (attempt < 24 && error instanceof Error && error.message === 'STORAGE_LOCKED') {
            await new Promise(resolve => setTimeout(resolve, 150));
            continue;
          }
          throw error;
        }
      }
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
