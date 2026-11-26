import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';

test('real_hash_worker_matches_independent_disk_hash_and_emits_bounded_progress', async ({
  app
}, testInfo) => {
  const fixture = await createFileFixture(app.artifactRoot, 8 * 1048576 + 37, 'Ảnh.bin');
  const peers = await app.createPeers();
  await peers.owner.goto(app.origin + '/tests/harness/host.html');
  await peers.owner.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'source';
    document.body.append(input);
  });
  await peers.owner.locator('#source').setInputFiles(fixture.path);
  const result = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').hashInput('source')
  );
  expect(result.manifest.fullFileSha256).toBe(fixture.sha256);
  expect(result.manifest.size).toBe(fixture.size);
  expect(result.manifest.name).toBe('Ảnh.bin');
  expect(result.progress.at(-1)).toBe(fixture.size);
  for (let i = 1; i < result.progress.length; i++)
    expect(result.progress[i] - result.progress[i - 1]).toBeLessThanOrEqual(1048576);
  expect(
    await peers.owner.evaluate(async () =>
      Reflect.get(window, 'peerDropHarness').hashInput('source', true)
    )
  ).toEqual({ aborted: true });
  await testInfo.attach('worker-hash', {
    body: JSON.stringify({
      size: fixture.size,
      sha256: fixture.sha256,
      configuredReadLimitBytes: 1048576,
      worker: true
    }),
    contentType: 'application/json'
  });
});
