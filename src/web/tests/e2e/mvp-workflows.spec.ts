import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  downloadDirectoryFile,
  openRecovery
} from '../harness/fixtures/ui-transfer';
import { collectDownload } from '../harness/fixtures/native-export';
import type { Page } from '@playwright/test';
import path from 'node:path';
async function exportAndCheck(
  page: Page,
  artifactRoot: string,
  source: { size: number; sha256: string },
  fileName: string
) {
  const artifact = await collectDownload(page, path.join(artifactRoot, 'mvp-export.bin'), () =>
    downloadDirectoryFile(page, fileName)
  );
  expect(artifact.size).toBe(source.size);
  expect(artifact.sha256).toBe(source.sha256);
  await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved');
  return { size: artifact.size, sha256: artifact.sha256 };
}
test('zero_byte_full_ui_workflow_saves_and_cleans_up', async ({ app }, testInfo) => {
  test.skip(true, 'Legacy manual OPFS workflow replaced by VGO dual-engine storage');
  const source = await createFileFixture(app.artifactRoot, 0, 'rỗng.bin');
  const peers = await pairUi(app);
  await chooseAndOffer(peers.owner, source.path);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  const artifact = await exportAndCheck(peers.guest, app.artifactRoot, source, 'rỗng.bin');
  await testInfo.attach('mvp-zero-byte-export', {
    body: JSON.stringify(artifact),
    contentType: 'application/json'
  });
});
test('interrupt_reopen_repair_resume_then_export_independent_artifact', async ({
  app
}, testInfo) => {
  test.skip(true, 'Legacy manual OPFS workflow replaced by VGO dual-engine storage');
  test.setTimeout(90000);
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      })
    );
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'khôi phục.bin');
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
  await peers.owner.getByLabel('Re-select file to resume sending').setInputFiles(source.path);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  const artifact = await exportAndCheck(peers.guest, app.artifactRoot, source, 'khôi phục.bin');
  await peers.guest.reload();
  await expect(peers.guest.getByText('Manage local data', { exact: true })).toHaveCount(0);
  await expect(peers.guest.getByTestId('resume-record')).toHaveCount(0);
  await testInfo.attach('mvp-resume-export', {
    body: JSON.stringify({ ...artifact, relaunched: true, newPair: true, safePrefix: 1048576 }),
    contentType: 'application/json'
  });
});
test('backend_stopped_current_file_finishes_and_exports_without_signaling', async ({
  app
}, testInfo) => {
  test.skip(true, 'Legacy manual OPFS workflow replaced by VGO dual-engine storage');
  test.setTimeout(75000);
  app.beforePeerLoad = page =>
    page.addInitScript(() => {
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', {
        stallStorage: true,
        stallAfterBytes: 1048576
      });
      const events: unknown[] = [];
      Reflect.set(window, '__PEERDROP_TEST_BOUNDARY_LOG__', events);
      const record = (entry: unknown) => {
        events.push({ at: performance.now(), entry });
        if (events.length > 100) events.shift();
      };
      const send = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (value) {
        if (typeof value === 'string') {
          try {
            const data = JSON.parse(value);
            if (
              [
                'ERROR',
                'BLOCK_BEGIN',
                'BLOCK_END',
                'CHECKPOINT_ACK',
                'FILE_END',
                'FILE_VERIFIED'
              ].includes(data.type)
            )
              record({
                boundary: 'control-send',
                type: data.type,
                code: data.code,
                index: data.index,
                durableOffset: data.durableOffset
              });
          } catch {}
        }
        return Reflect.apply(send, this, [value]);
      };
      const observed = new WeakSet<Worker>(),
        post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (value, ...options) {
        if (!observed.has(this)) {
          observed.add(this);
          this.addEventListener('message', event => {
            if (event.data?.error || event.data?.testBoundary)
              record({
                boundary: 'worker-reply',
                id: event.data.id,
                error: event.data.error,
                phase: event.data.testBoundary
              });
          });
          this.addEventListener('error', event =>
            record({ boundary: 'worker-error', message: event.message })
          );
        }
        if (value?.op)
          record({
            boundary: 'worker-request',
            id: value.id,
            op: value.op,
            index: value.op === 'commitBlock' ? value.args[1] : undefined
          });
        return Reflect.apply(post, this, [value, ...options]);
      };
    });
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'offline.bin');
  const peers = await pairUi(app);
  try {
    await chooseAndOffer(peers.owner, source.path);
    await acceptBatch(peers.guest);
    await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute(
      'data-durable',
      '1048576'
    );
    await app.backend.stop();
    for (const page of [peers.owner, peers.guest])
      await expect(page.getByTestId('control-status')).not.toHaveAttribute(
        'data-state',
        'connected'
      );
    await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
    await Promise.all([peers.owner, peers.guest].map(expectVerified));
    const artifact = await exportAndCheck(peers.guest, app.artifactRoot, source, 'offline.bin');
    await expect(peers.owner.getByTestId('send-batch')).toBeDisabled();
    await testInfo.attach('mvp-offline-export', {
      body: JSON.stringify({ ...artifact, backendStopped: true }),
      contentType: 'application/json'
    });
  } finally {
    for (const [name, page] of [
      ['owner', peers.owner],
      ['guest', peers.guest]
    ] as const)
      await testInfo.attach('outage-boundaries-' + name, {
        body: JSON.stringify(
          await page.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_BOUNDARY_LOG__'))
        ),
        contentType: 'application/json'
      });
  }
});
