import { test, expect } from '../harness/fixtures/local-app';
import { connectModulePair } from '../harness/fixtures/module-connection';
import { collectDownload } from '../harness/fixtures/native-export';
import { createHash } from 'node:crypto';
import path from 'node:path';

test('native_batch_awaits_directory_and_each_close_before_starting_the_next_file', async ({
  app
}) => {
  test.setTimeout(90_000);
  const peers = await connectModulePair(app);
  const receiver = peers.guest;
  for (const page of [peers.owner, receiver]) {
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'peerDropHarness').rtc.state))
      .toBe('connected');
    await page.evaluate(
      async hold => Reflect.get(window, 'peerDropHarness').initBatch(hold),
      page === receiver
    );
  }
  const files = [
    { name: 'Ảnh.bin', buffer: Buffer.alloc(2 * 1_048_576 + 17, 23) },
    { name: 'empty.txt', buffer: Buffer.alloc(0) },
    { name: 'last.bin', buffer: Buffer.from('PeerDrop batch') }
  ];
  await peers.owner
    .locator('#batch-source')
    .setInputFiles(files.map(file => ({ ...file, mimeType: 'application/octet-stream' })));
  await peers.owner.evaluate(() => Reflect.get(window, 'peerDropHarness').offerBatch());
  const state = async () =>
    peers.owner.evaluate(() => Reflect.get(window, 'peerDropHarness').batchSnapshot());
  await expect
    .poll(async () =>
      receiver.evaluate(() => Reflect.get(window, 'peerDropHarness').batchSnapshot()?.stage)
    )
    .toBe('awaiting-consent');
  expect(
    await receiver.evaluate(() => Reflect.get(window, 'peerDropHarness').storage.list())
  ).toEqual([]);
  await receiver.evaluate(() => Reflect.get(window, 'peerDropHarness').acceptBatch());
  await expect
    .poll(() => receiver.evaluate(() => Reflect.get(window, 'peerDropHarness').batchCloseHeld()))
    .toBe(true);
  expect((await state()).entries.map((entry: { stage: string }) => entry.stage)).toEqual([
    'verified',
    'queued',
    'queued'
  ]);
  await receiver.evaluate(() => Reflect.get(window, 'peerDropHarness').releaseBatchClose());
  await expect.poll(async () => (await state()).stage, { timeout: 40_000 }).toBe('done');
  for (const file of files) {
    const artifact = await collectDownload(
      receiver,
      path.join(app.artifactRoot, 'saved-' + file.name),
      () =>
        receiver.evaluate(
          name => Reflect.get(window, 'peerDropHarness').downloadBatchFile(name),
          file.name
        )
    );
    expect(artifact.size).toBe(file.buffer.length);
    expect(artifact.sha256).toBe(createHash('sha256').update(file.buffer).digest('hex'));
  }
});
