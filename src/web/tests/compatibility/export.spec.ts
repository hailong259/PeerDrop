import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import { collectDownload, collectSandbox } from '../harness/fixtures/native-export';
import path from 'node:path';
test('native_export_capabilities_and_real_download_preserve_verified_source', async ({
  app
}, testInfo) => {
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576);
  const peers = await app.createPeers();
  const page = peers.owner;
  await page.goto(app.origin + '/tests/harness/host.html');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'source';
    input.type = 'file';
    document.body.append(input);
  });
  await page.locator('#source').setInputFiles(source.path);
  const record = await page.evaluate(async () => {
    const h = Reflect.get(window, 'peerDropHarness');
    const r = await h.stageInput('source');
    if (!(await h.storage.verify(r.manifest.transferId)))
      throw new Error('Fixture verification failed');
    await h.storage.close(r.manifest.transferId);
    return r;
  });
  const writable = await page.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').sandboxWritableSupported()
  );
  const modes: string[] = [];
  let peak = 0;
  if (writable) {
    const result = await page.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').exportRecord(id, 'sandbox'),
      record.manifest.transferId
    );
    expect(result.outcome).toEqual({ kind: 'saved' });
    peak = result.maxExportBufferBytes;
    const artifact = await collectSandbox(page, path.join(app.artifactRoot, 'webkit-sandbox.bin'));
    expect(artifact.sha256).toBe(source.sha256);
    expect(artifact.size).toBe(source.size);
    modes.push('sandbox-native-file-handle');
  } else modes.push('native-writable-unsupported; source retained');
  const artifact = await collectDownload(
    page,
    path.join(app.artifactRoot, 'webkit-download.bin'),
    () =>
      page.evaluate(
        async id => Reflect.get(window, 'peerDropHarness').exportRecord(id, 'download'),
        record.manifest.transferId
      )
  );
  expect(artifact.result.outcome).toEqual({ kind: 'download-started' });
  expect(artifact.result.record.stage).toBe('export-pending');
  expect(artifact.sha256).toBe(source.sha256);
  expect(artifact.size).toBe(source.size);
  peak = Math.max(peak, artifact.result.maxExportBufferBytes);
  expect(peak).toBeLessThanOrEqual(1048576);
  modes.push('real-browser-download');
  await page.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').confirmExport(id, false),
    record.manifest.transferId
  );
  expect(
    await page.evaluate(
      async id => (await Reflect.get(window, 'peerDropHarness').storage.get(id)).stage,
      record.manifest.transferId
    )
  ).toBe('saved');
  await testInfo.attach('export-profile', {
    body: JSON.stringify({
      browser: testInfo.project.name,
      exportModes: modes,
      size: artifact.size,
      sha256: artifact.sha256,
      maxExportBufferBytes: peak
    }),
    contentType: 'application/json'
  });
});
