import { test, expect } from '../harness/fixtures/local-app';
import { connectModulePair } from '../harness/fixtures/module-connection';
import { createFileFixture } from '../harness/fixtures/files';
import type { Page } from '@playwright/test';
async function source(page: Page, filename: string) {
  await page.evaluate(() => {
    const el = document.createElement('input');
    el.id = 'source';
    el.type = 'file';
    document.body.append(el);
  });
  await page.locator('#source').setInputFiles(filename);
}
async function ready(page: Page) {
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'peerDropHarness').rtc.state), {
      timeout: 25000
    })
    .toBe('connected');
}
async function consent(page: Page) {
  await expect
    .poll(() => page.evaluate(() => !!Reflect.get(window, 'peerDropHarness').transfer.offer))
    .toBe(true);
  await page.evaluate(async () => Reflect.get(window, 'peerDropHarness').acceptTransfer());
}
async function verified(page: Page) {
  await expect
    .poll(
      () => page.evaluate(() => Reflect.get(window, 'peerDropHarness').transfer.progress?.stage),
      { timeout: 60000 }
    )
    .toBe('verified');
}
for (const size of [0, 8 * 1048576, 64 * 1048576])
  test(`native_rtc_storage_hash_round_trip_${size}_bytes`, async ({ app }, testInfo) => {
    test.setTimeout(90000);
    const fixture = await createFileFixture(app.artifactRoot, size);
    const peers = await connectModulePair(app);
    await Promise.all([peers.owner, peers.guest].map(ready));
    await peers.owner.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
    await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
    await source(peers.owner, fixture.path);
    await peers.owner.evaluate(async () =>
      Reflect.get(window, 'peerDropHarness').offerInput('source')
    );
    await consent(peers.guest);
    await Promise.all([peers.owner, peers.guest].map(verified));
    const id = await peers.guest.evaluate(
      () => Reflect.get(window, 'peerDropHarness').transfer.offer.transferId
    );
    expect(
      await peers.guest.evaluate(
        async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
        id
      )
    ).toEqual({ size, hash: fixture.sha256 });
    const metrics = await Promise.all(
      [peers.owner, peers.guest].map(page =>
        page.evaluate(() => ({
          ...Reflect.get(window, 'peerDropHarness').transfer.controller.metrics
        }))
      )
    );
    for (const value of metrics) {
      expect(value.maxEngineBufferBytes).toBeLessThan(32 * 1048576);
      expect(value.maxOutstandingBytes).toBeLessThanOrEqual(8 * 1048576);
    }
    expect(metrics[0].maxHashBufferBytes).toBeLessThanOrEqual(Math.min(size, 1048576));
    expect(metrics[1].maxStorageBufferBytes).toBeLessThanOrEqual(Math.min(size, 1048576));
    await testInfo.attach('transfer-evidence', {
      body: JSON.stringify(
        {
          size,
          sha256: fixture.sha256,
          metrics,
          scope:
            'native Chromium local RTC, worker/OPFS/IDB; engine byte buffers, excludes browser/OS RAM'
        },
        null,
        2
      ),
      contentType: 'application/json'
    });
  });
test('slow_native_storage_stalls_at_credit_then_completes_without_growing_buffers', async ({
  app
}, testInfo) => {
  const fixture = await createFileFixture(app.artifactRoot, 12 * 1048576);
  const peers = await connectModulePair(app);
  await Promise.all([peers.owner, peers.guest].map(ready));
  await peers.owner.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await peers.guest.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').initTransfer({ stallStorage: true })
  );
  await source(peers.owner, fixture.path);
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').offerInput('source')
  );
  await consent(peers.guest);
  await expect
    .poll(() =>
      peers.owner.evaluate(
        () => Reflect.get(window, 'peerDropHarness').transfer.controller.metrics.maxOutstandingBytes
      )
    )
    .toBe(8 * 1048576);
  expect(
    await peers.guest.evaluate(
      () => Reflect.get(window, 'peerDropHarness').transfer.progress.durableOffset
    )
  ).toBe(0);
  await peers.guest.evaluate(() => Reflect.get(window, 'peerDropHarness').releaseStorage());
  await Promise.all([peers.owner, peers.guest].map(verified));
  const id = await peers.guest.evaluate(
    () => Reflect.get(window, 'peerDropHarness').transfer.offer.transferId
  );
  expect(
    await peers.guest.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
      id
    )
  ).toEqual({ size: fixture.size, hash: fixture.sha256 });
  expect(
    await peers.guest.evaluate(
      () => Reflect.get(window, 'peerDropHarness').transfer.controller.metrics.maxEngineBufferBytes
    )
  ).toBeLessThan(32 * 1048576);
  const metrics = await Promise.all(
    [peers.owner, peers.guest].map(page =>
      page.evaluate(() => ({
        ...Reflect.get(window, 'peerDropHarness').transfer.controller.metrics
      }))
    )
  );
  await testInfo.attach('credit-stall-evidence', {
    body: JSON.stringify({
      size: fixture.size,
      metrics,
      storageFault: 'first flush held until explicit harness release; real journal/write resumes'
    }),
    contentType: 'application/json'
  });
});
test('corrupt_real_channel_frame_never_advances_checkpoint', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await connectModulePair(app);
  await Promise.all([peers.owner, peers.guest].map(ready));
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').initTransfer({ corruptFrame: true })
  );
  await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await source(peers.owner, fixture.path);
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').offerInput('source')
  );
  await consent(peers.guest);
  await expect
    .poll(() =>
      peers.guest.evaluate(() => Reflect.get(window, 'peerDropHarness').transfer.progress.stage)
    )
    .toBe('failed');
  expect(
    await peers.guest.evaluate(async () => {
      const h = Reflect.get(window, 'peerDropHarness');
      return (await h.storage.get(h.transfer.offer.transferId)).checkpoint.durableOffset;
    })
  ).toBe(0);
});
test('stale_epoch_frame_is_discarded_before_valid_file_is_verified', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await connectModulePair(app);
  await Promise.all([peers.owner, peers.guest].map(ready));
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').initTransfer({ staleEpochFrame: true })
  );
  await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await source(peers.owner, fixture.path);
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').offerInput('source')
  );
  await consent(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(verified));
  const id = await peers.guest.evaluate(
    () => Reflect.get(window, 'peerDropHarness').transfer.offer.transferId
  );
  expect(
    await peers.guest.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
      id
    )
  ).toEqual({ size: fixture.size, hash: fixture.sha256 });
});
test('receiver_rejects_without_data_or_partial_file', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await connectModulePair(app);
  await Promise.all([peers.owner, peers.guest].map(ready));
  await peers.owner.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await source(peers.owner, fixture.path);
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').offerInput('source')
  );
  await expect
    .poll(() => peers.guest.evaluate(() => !!Reflect.get(window, 'peerDropHarness').transfer.offer))
    .toBe(true);
  await peers.guest.evaluate(() => {
    const h = Reflect.get(window, 'peerDropHarness');
    h.transfer.controller.reject(h.transfer.offer.transferId);
  });
  await expect
    .poll(() =>
      peers.owner.evaluate(() => Reflect.get(window, 'peerDropHarness').transfer.progress.stage)
    )
    .toBe('cancelled');
  expect(
    await peers.owner.evaluate(
      () => Reflect.get(window, 'peerDropHarness').transfer.controller.metrics.binaryFramesSent
    )
  ).toBe(0);
  expect(
    await peers.guest.evaluate(async () => {
      const h = Reflect.get(window, 'peerDropHarness');
      return h.storage.get(h.transfer.offer.transferId);
    })
  ).toBeNull();
});
