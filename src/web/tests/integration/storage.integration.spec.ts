import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import type { Page } from '@playwright/test';

async function input(page: Page, origin: string, filename: string) {
  await page.goto(origin + '/tests/harness/host.html');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'source';
    input.type = 'file';
    document.body.append(input);
  });
  await page.locator('#source').setInputFiles(filename);
}
test('real_worker_journal_verifies_bytes_and_survives_reload', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 2 * 1048576 + 37);
  const peers = await app.createPeers();
  await input(peers.owner, app.origin, fixture.path);
  const record = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').stageInput('source')
  );
  expect(record.checkpoint.durableOffset).toBe(fixture.size);
  expect(
    await peers.owner.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storage.verify(id),
      record.manifest.transferId
    )
  ).toBe(true);
  expect(
    await peers.owner.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storageSnapshot(id),
      record.manifest.transferId
    )
  ).toEqual({ size: fixture.size, hash: fixture.sha256 });
  await peers.owner.reload();
  await peers.owner.evaluate(async () => Reflect.get(window, 'peerDropHarness').initStorage());
  const recovered = await peers.owner.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').storage.recover(id),
    record.manifest.transferId
  );
  expect(recovered.checkpoint.durableOffset).toBe(fixture.size);
  expect(recovered.stage).toBe('verified');
});
test('second_tab_cannot_write_until_exclusive_lease_is_released', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 1048576);
  const peers = await app.createPeers();
  await input(peers.owner, app.origin, fixture.path);
  const record = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').stageInput('source', 0)
  );
  const tab = await peers.ownerContext.newPage();
  await tab.goto(app.origin + '/tests/harness/host.html');
  await tab.evaluate(async () => Reflect.get(window, 'peerDropHarness').initStorage());
  const denied = await tab.evaluate(async id => {
    try {
      await Reflect.get(window, 'peerDropHarness').storage.recover(id);
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  }, record.manifest.transferId);
  expect(denied).toBe('STORAGE_LOCKED');
  await peers.owner.evaluate(
    async id => Reflect.get(window, 'peerDropHarness').storage.close(id),
    record.manifest.transferId
  );
  expect(
    (
      await tab.evaluate(
        async id => Reflect.get(window, 'peerDropHarness').storage.recover(id),
        record.manifest.transferId
      )
    ).checkpoint.durableOffset
  ).toBe(0);
});
for (const mode of ['short', 'corrupt'] as const)
  test(`real_${mode}_file_rolls_back_metadata_and_truncates_suffix`, async ({ app }) => {
    const fixture = await createFileFixture(app.artifactRoot, 2 * 1048576);
    const peers = await app.createPeers();
    await input(peers.owner, app.origin, fixture.path);
    const record = await peers.owner.evaluate(async () =>
      Reflect.get(window, 'peerDropHarness').stageInput('source')
    );
    await peers.owner.evaluate(
      async ({ id, mode }) => {
        const h = Reflect.get(window, 'peerDropHarness');
        await h.storage.close(id);
        await h.mutatePartial(id, mode);
      },
      { id: record.manifest.transferId, mode }
    );
    const recovered = await peers.owner.evaluate(
      async id => Reflect.get(window, 'peerDropHarness').storage.recover(id),
      record.manifest.transferId
    );
    expect(recovered.checkpoint).toEqual({ durableOffset: 1048576, nextBlockIndex: 1 });
    expect(
      await peers.owner.evaluate(
        async id =>
          Reflect.get(window, 'peerDropHarness')
            .storage.getFile(id)
            .then((file: File) => file.size),
        record.manifest.transferId
      )
    ).toBe(1048576);
    expect(
      await peers.owner.evaluate(
        async id => Reflect.get(window, 'peerDropHarness').blockRecord(id, 1),
        record.manifest.transferId
      )
    ).toBeNull();
  });
for (const phase of ['write-complete', 'flush', 'journal-commit'] as const)
  test(`worker_termination_at_${phase}_recovers_only_durable_prefix`, async ({ app }) => {
    const fixture = await createFileFixture(app.artifactRoot, 3 * 1048576);
    const peers = await app.createPeers();
    await input(peers.owner, app.origin, fixture.path);
    const recovered = await peers.owner.evaluate(
      async phase => Reflect.get(window, 'peerDropHarness').crashInput('source', phase),
      phase
    );
    const expected = phase === 'journal-commit' ? 2 * 1048576 : 1048576;
    expect(recovered.checkpoint.durableOffset).toBe(expected);
    expect(
      await peers.owner.evaluate(
        async id =>
          Reflect.get(window, 'peerDropHarness')
            .storage.getFile(id)
            .then((file: File) => file.size),
        recovered.manifest.transferId
      )
    ).toBe(expected);
  });
test('injected_quota_error_keeps_real_journal_checkpoint', async ({ app }) => {
  const fixture = await createFileFixture(app.artifactRoot, 2 * 1048576);
  const peers = await app.createPeers();
  await input(peers.owner, app.origin, fixture.path);
  const result = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').quotaInput('source')
  );
  expect(result.code).toBe('STORAGE_QUOTA_EXCEEDED');
  expect(result.record.checkpoint.durableOffset).toBe(1048576);
});
