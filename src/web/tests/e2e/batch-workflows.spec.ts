import { test, expect } from '../harness/fixtures/local-app';
import { pairUi } from '../harness/fixtures/ui-transfer';
import { collectDownload } from '../harness/fixtures/native-export';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Page } from '@playwright/test';

const samples = [
  { name: 'Ảnh.bin', buffer: Buffer.alloc(1048593, 4) },
  { name: 'empty.txt', buffer: Buffer.alloc(0) }
];
const directoryMode = (page: Page, mode: string) =>
  page.evaluate(value => Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', value), mode);
async function offer(page: Page) {
  await page
    .getByLabel('Choose files to send', { exact: true })
    .setInputFiles(samples.map(file => ({ ...file, mimeType: 'application/octet-stream' })));
  await page.getByRole('button', { name: 'Send 2 files now', exact: true }).click();
}
async function artifact(page: Page, filename: string, disk: string) {
  return collectDownload(page, disk, () =>
    page.evaluate(async name => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle('peerdrop-receive-sandbox');
      const file = await (await directory.getFileHandle(name)).getFile();
      const url = URL.createObjectURL(file),
        link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      window.addEventListener('pagehide', () => URL.revokeObjectURL(url), { once: true });
    }, filename)
  );
}

test('desktop_and_mobile_receive_a_batch_after_one_directory_choice', async ({ app }) => {
  const { owner, guest } = await pairUi(app);
  await directoryMode(guest, 'cancel');
  await offer(owner);
  await expect(guest.getByTestId('incoming-name')).toHaveText(samples.map(file => file.name));
  await guest.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true }).click();
  await expect(guest.getByTestId('incoming-offer-card')).toBeVisible();
  await expect(
    guest.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true })
  ).toBeEnabled();
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'awaiting-consent');
  await expect(guest.getByTestId('resume-record')).toHaveCount(0);
  await directoryMode(guest, 'sandbox');
  await guest.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true }).click();
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'done', {
    timeout: 30000
  });
  for (const file of samples) {
    const saved = await artifact(
      guest,
      file.name,
      path.join(app.artifactRoot, 'app-saved-' + file.name)
    );
    expect(saved.sha256).toBe(createHash('sha256').update(file.buffer).digest('hex'));
  }
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('unsupported_picker_and_rejected_batch_leave_no_received_file', async ({ app }) => {
  const { owner, guest } = await pairUi(app);
  await directoryMode(guest, 'unsupported');
  await offer(owner);
  await expect(guest.getByRole('button', { name: 'Accept & Download', exact: true })).toBeVisible();
  await guest.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'rejected');
  await expect(guest.getByTestId('resume-record')).toHaveCount(0);
});

test('revoked_write_access_can_retry_without_resending_verified_file', async ({ app }) => {
  const { owner, guest } = await pairUi(app);
  await directoryMode(guest, 'close-fail');
  await offer(owner);
  await guest.getByRole('button', { name: 'Choose Save Folder & Accept', exact: true }).click();
  await expect(guest.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'stopped');
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'stopped');
  await expect(
    guest.getByRole('button', { name: 'Choose folder & save again', exact: true })
  ).toBeVisible();
  await directoryMode(guest, 'sandbox');
  await guest.getByRole('button', { name: 'Choose folder & save again', exact: true }).click();
  await expect(owner.locator('.compact-batch-list .item-stage-saved')).toHaveCount(1);
  await owner.getByRole('button', { name: 'Resume batch queue', exact: true }).click();
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'done', {
    timeout: 30000
  });
  await expect(owner.getByTestId('batch-progress')).toContainText('2/2 files sent');
});
