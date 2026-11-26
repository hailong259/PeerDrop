import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
test('native_storage_capabilities_verify_recover_and_retain_partial', async ({ app }, testInfo) => {
  const fixture = await createFileFixture(app.artifactRoot, 1048576 + 37);
  const peers = await app.createPeers();
  await peers.owner.goto(app.origin + '/tests/harness/host.html');
  const capability = await peers.owner.evaluate(async () => {
    const h = Reflect.get(window, 'peerDropHarness');
    try {
      return { supported: true, value: await h.initStorage() };
    } catch (error) {
      return { supported: false, code: (error as Error).message };
    }
  });
  await testInfo.attach('storage-capabilities', {
    body: JSON.stringify(capability),
    contentType: 'application/json'
  });
  if (!capability.supported) {
    expect(capability.code).toBe('STORAGE_UNSUPPORTED');
    expect(
      await peers.owner.evaluate(() => Reflect.get(window, 'peerDropHarness').storage)
    ).toBeUndefined();
    return;
  }
  await peers.owner.evaluate(() => {
    const el = document.createElement('input');
    el.id = 'source';
    el.type = 'file';
    document.body.append(el);
  });
  await peers.owner.locator('#source').setInputFiles(fixture.path);
  const record = await peers.owner.evaluate(async () =>
    Reflect.get(window, 'peerDropHarness').stageInput('source')
  );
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
