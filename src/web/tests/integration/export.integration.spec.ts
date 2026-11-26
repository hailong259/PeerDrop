import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import { collectDownload, collectSandbox } from '../harness/fixtures/native-export';
import path from 'node:path';
import type { LocalApp } from '../harness/fixtures/local-app';
async function verifiedRecord(app: LocalApp) {
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576);
  const peers = await app.createPeers();
  await peers.owner.goto(app.origin + '/tests/harness/host.html');
  await peers.owner.evaluate(() => {
    const el = document.createElement('input');
    el.id = 'source';
    el.type = 'file';
    document.body.append(el);
  });
  await peers.owner.locator('#source').setInputFiles(fixture.path);
  const record = await peers.owner.evaluate(async () => {
    const h = Reflect.get(window, 'peerDropHarness');
    const record = await h.stageInput('source');
    await h.storage.verify(record.manifest.transferId);
    await h.storage.close(record.manifest.transferId);
    return h.storage.get(record.manifest.transferId);
  });
  return { fixture, page: peers.owner, record };
}
test('real_sandbox_native_export_streams_closes_and_matches_independent_artifact_hash', async ({
  app
}, testInfo) => {
  const { fixture, page, record } = await verifiedRecord(app);
  const result = await page.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').exportRecord(id, 'sandbox'),
    record.manifest.transferId
  );
  expect(result.outcome).toEqual({ kind: 'saved' });
  expect(result.record.stage).toBe('saved');
  expect(result.maxExportBufferBytes).toBeLessThanOrEqual(1048576);
  const artifact = await collectSandbox(page, path.join(app.artifactRoot, 'native-export.bin'));
  expect(artifact.size).toBe(fixture.size);
  expect(artifact.sha256).toBe(fixture.sha256);
  await testInfo.attach('native-export', {
    body: JSON.stringify({
      exportMode: 'sandbox file handle replaces OS picker',
      size: artifact.size,
      sha256: artifact.sha256,
      maxExportBufferBytes: result.maxExportBufferBytes
    }),
    contentType: 'application/json'
  });
});
test('directory_export_renames_collision_and_preserves_real_existing_bytes', async ({ app }) => {
  const { fixture, page, record } = await verifiedRecord(app);
  const result = await page.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').exportToDirectory(id),
    record.manifest.transferId
  );
  expect(result.outcome).toEqual({ kind: 'saved' });
  expect(result.record.savedFileName).toContain(' (1).');
  expect(result.original).toEqual([13, 14, 15]);
  const artifact = await collectSandbox(page, path.join(app.artifactRoot, 'directory-export.bin'));
  expect(artifact.size).toBe(fixture.size);
  expect(artifact.sha256).toBe(fixture.sha256);
});
test('real_browser_download_retains_partial_until_artifact_checked_and_user_confirms', async ({
  app
}) => {
  const { fixture, page, record } = await verifiedRecord(app);
  const artifact = await collectDownload(page, path.join(app.artifactRoot, 'download.bin'), () =>
    page.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').exportRecord(id, 'download'),
      record.manifest.transferId
    )
  );
  expect(artifact.result.outcome).toEqual({ kind: 'download-started' });
  expect(artifact.result.record.stage).toBe('export-pending');
  expect(artifact.sha256).toBe(fixture.sha256);
  expect(artifact.size).toBe(fixture.size);
  await page.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').confirmExport(id, true),
    record.manifest.transferId
  );
  expect(
    await page.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storage.get(id),
      record.manifest.transferId
    )
  ).toBeNull();
});
for (const mode of ['cancel', 'quota', 'close-fail'] as const)
  test(`native_${mode}_keeps_real_verified_source_and_journal`, async ({ app }) => {
    const { fixture, page, record } = await verifiedRecord(app);
    const result = await page.evaluate(
      async ({ id, mode }) => Reflect.get(window, 'peerDropHarness').exportRecord(id, mode),
      { id: record.manifest.transferId, mode }
    );
    expect(result.outcome.kind).toBe(mode === 'cancel' ? 'cancelled' : 'failed');
    expect(result.record.stage).toBe('verified');
    expect(
      await page.evaluate(
        async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
        record.manifest.transferId
      )
    ).toEqual({ size: fixture.size, hash: fixture.sha256 });
  });
for (const mode of ['short', 'corrupt'] as const)
  test(`real_${mode}_source_cannot_be_exported_or_relabelled_verified`, async ({ app }) => {
    const { page, record } = await verifiedRecord(app);
    const id = record.manifest.transferId;
    await page.evaluate(
      async ({ id, mode }) => Reflect.get(window, 'peerDropHarness').mutatePartial(id, mode),
      { id, mode }
    );
    const result = await page.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').exportRecord(id, 'sandbox'),
      id
    );
    expect(result.outcome).toEqual({
      kind: 'failed',
      code: mode === 'short' ? 'FILE_SIZE_MISMATCH' : 'FILE_HASH_MISMATCH'
    });
    expect(result.record.stage).toBe('failed');
    const recovered = await page.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storage.recover(id),
      id
    );
    expect(recovered.checkpoint.durableOffset).toBe(1048576);
  });
