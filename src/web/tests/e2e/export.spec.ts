import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import { openLocalFiles, storedFile } from '../harness/fixtures/ui-transfer';
import { collectDownload } from '../harness/fixtures/native-export';
import path from 'node:path';
import type { Page } from '@playwright/test';
async function seedVerified(page: Page, origin: string, filename: string) {
  await page.goto(origin + '/tests/harness/host.html');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'legacy-source';
    input.type = 'file';
    document.body.append(input);
  });
  await page.locator('#legacy-source').setInputFiles(filename);
  await page.evaluate(async () => {
    const h = Reflect.get(window, 'peerDropHarness');
    const record = await h.stageInput('legacy-source');
    await h.storage.verify(record.manifest.transferId);
    await h.storage.close(record.manifest.transferId);
  });
  await page.goto(origin);
  await expect(page.getByTestId('history-row')).toHaveAttribute('data-stage', 'verified');
  await openLocalFiles(page);
}
test('download_ui_waits_for_confirmation_then_cleans_up_only_when_requested', async ({ app }) => {
  test.skip(true, 'Legacy manual OPFS export UI replaced by VGO dual-engine automatic storage');
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'export.bin');
  const peers = await app.createPeers();
  await seedVerified(peers.guest, app.origin, source.path);
  const row = peers.guest
    .getByTestId('history-row')
    .filter({ has: peers.guest.getByRole('heading', { name: 'export.bin', exact: true }) });
  await expect(row.getByRole('button', { name: 'Tải xuống', exact: true })).toBeVisible();
  const artifact = await collectDownload(
    peers.guest,
    path.join(app.artifactRoot, 'ui-export.bin'),
    () => row.getByRole('button', { name: 'Tải xuống', exact: true }).click()
  );
  expect(artifact.size).toBe(source.size);
  expect(artifact.sha256).toBe(source.sha256);
  await expect(row).toHaveAttribute('data-stage', 'export-pending');
  expect((await storedFile(peers.guestContext, app.origin, 'export.bin'))?.stage).toBe(
    'export-pending'
  );
  await row.getByRole('button', { name: 'Xác nhận đã lưu', exact: true }).click();
  await expect(row).toHaveAttribute('data-stage', 'saved');
  expect((await storedFile(peers.guestContext, app.origin, 'export.bin'))?.stage).toBe('saved');
  await row
    .getByRole('button', { name: 'Xác nhận và xóa bản trong trình duyệt', exact: true })
    .click();
  await expect(row).toHaveCount(0);
  expect(await storedFile(peers.guestContext, app.origin, 'export.bin')).toBeNull();
});
test('native_save_ui_closes_real_sandbox_file_and_retains_source_until_explicit_cleanup', async ({
  app
}, testInfo) => {
  test.skip(true, 'Legacy manual OPFS export UI replaced by VGO dual-engine automatic storage');
  const source = await createFileFixture(app.artifactRoot, 8 * 1048576, 'native.bin');
  const peers = await app.createPeers();
  await seedVerified(peers.guest, app.origin, source.path);
  const row = peers.guest.getByTestId('history-row');
  await row.getByRole('button', { name: 'Lưu file', exact: true }).click();
  await expect(row).toHaveAttribute('data-stage', 'saved');
  const artifact = await collectDownload(
    peers.guest,
    path.join(app.artifactRoot, 'native-ui.bin'),
    () =>
      peers.guest.evaluate(async () => Reflect.get(window, '__PEERDROP_TEST_EXPORT_COLLECT__')())
  );
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_EXPORT_RELEASE__')());
  expect(artifact.size).toBe(source.size);
  expect(artifact.sha256).toBe(source.sha256);
  expect((await storedFile(peers.guestContext, app.origin, 'native.bin'))?.stage).toBe('saved');
  await testInfo.attach('exported-ui', {
    body: await peers.guest.screenshot({ fullPage: true }),
    contentType: 'image/png'
  });
  await row
    .getByRole('button', { name: 'Xác nhận và xóa bản trong trình duyệt', exact: true })
    .click();
  await expect(row).toHaveCount(0);
});
for (const mode of ['cancel', 'quota', 'close-fail'] as const)
  test(`native_${mode}_ui_preserves_verified_source`, async ({ app }) => {
    test.skip(true, 'Legacy manual OPFS export UI replaced by VGO dual-engine automatic storage');
    const source = await createFileFixture(app.artifactRoot, 8193, 'retained.bin');
    const peers = await app.createPeers();
    await seedVerified(peers.guest, app.origin, source.path);
    await peers.guest
      .getByTestId('history-row')
      .getByRole('button', { name: 'Lưu file', exact: true })
      .click();
    if (mode === 'cancel')
      await expect(
        peers.guest.getByText('Đã hủy xuất file; bản trong trình duyệt vẫn được giữ lại.', {
          exact: true
        })
      ).toBeVisible();
    else
      await expect(peers.guest.locator('[data-error-code]')).toHaveAttribute(
        'data-error-code',
        mode === 'quota' ? 'EXPORT_QUOTA_EXCEEDED' : 'EXPORT_PERMISSION_DENIED'
      );
    await expect(peers.guest.getByTestId('history-row')).toHaveAttribute('data-stage', 'verified');
    expect(await storedFile(peers.guestContext, app.origin, 'retained.bin')).toEqual({
      stage: 'verified',
      size: source.size,
      hash: source.sha256
    });
  });
