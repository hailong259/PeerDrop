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
    .poll(() => page.evaluate(() => !!Reflect.get(window, 'peerDropHarness').transfer.offer), {
      timeout: 25000
    })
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

test('streaming_transfer_offers_immediately_without_upfront_hashing', async ({ app }, testInfo) => {
  test.setTimeout(90000);
  const size = 16 * 1048576; // 16MB
  const fixture = await createFileFixture(app.artifactRoot, size, 'zero-prep.bin');
  const peers = await connectModulePair(app);
  await Promise.all([peers.owner, peers.guest].map(ready));

  await peers.owner.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());
  await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').initTransfer());

  await source(peers.owner, fixture.path);

  // Measure latency to FILE_OFFER: with streaming hash / fast fingerprint,
  // offer generation must happen almost instantly (< 200ms in headless browser vs seconds for 16MB)
  const startTime = Date.now();
  await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').offerInput('source')
  );
  await expect
    .poll(
      () => peers.guest.evaluate(() => !!Reflect.get(window, 'peerDropHarness').transfer.offer),
      { timeout: 5000 }
    )
    .toBe(true);
  const offerLatency = Date.now() - startTime;

  expect(offerLatency).toBeLessThan(1000);

  const offer = await peers.guest.evaluate(
    () => Reflect.get(window, 'peerDropHarness').transfer.offer
  );
  expect(offer.protocolVersion).toBe(2);
  expect(offer.fastFingerprint).toHaveLength(64);

  // Accept and finish transfer
  await peers.guest.evaluate(async () => Reflect.get(window, 'peerDropHarness').acceptTransfer());
  await Promise.all([peers.owner, peers.guest].map(verified));

  const id = offer.transferId;
  const snapshot = await peers.guest.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
    id
  );
  expect(snapshot.size).toBe(size);
  expect(snapshot.hash).toBe(fixture.sha256);

  await testInfo.attach('zero-prep-evidence', {
    body: JSON.stringify(
      {
        size,
        sha256: fixture.sha256,
        offerLatencyMs: offerLatency,
        protocolVersion: offer.protocolVersion,
        fastFingerprint: offer.fastFingerprint,
        verified: true
      },
      null,
      2
    ),
    contentType: 'application/json'
  });
});
