import {test,expect} from '../harness/fixtures/local-app';
import {pairUi} from '../harness/fixtures/ui-transfer';
import type {Page} from '@playwright/test';

// Simple 1x1 transparent PNG buffer
const PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

const sampleFiles = [
  { name: 'sample_photo.png', mimeType: 'image/png', buffer: PNG_BUFFER },
  { name: 'document.txt', mimeType: 'text/plain', buffer: Buffer.from('PeerDrop unit and e2e test content') }
];

async function chooseAndOfferMultiple(page: Page) {
  const picker = page.getByLabel('Chọn file gửi', { exact: true });
  await expect(picker).toBeEnabled();
  await picker.setInputFiles(sampleFiles);
  await page.getByRole('button', { name: `Gửi ${sampleFiles.length} file ngay`, exact: true }).click();
}

test('sender_ui_shows_dual_progress_sender_labels_no_cleanup_and_working_preview', async ({ app }) => {
  const { owner, guest } = await pairUi(app);

  // 1. Owner sends 2 files
  await chooseAndOfferMultiple(owner);

  // 2. Check initial UI on sender before receiver accepts
  await expect(owner.getByTestId('batch-overall-progress')).toBeVisible();
  await expect(owner.getByTestId('batch-stage')).toHaveText(/Đang chuẩn bị file|Đang chờ máy kia xác nhận/);

  // 3. Guest accepts the batch transfer into sandbox directory
  await guest.getByRole('button', { name: 'Chọn thư mục lưu & Nhận', exact: true }).click();

  // 4. Wait for transfer to complete on both sides
  await expect(owner.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'done', { timeout: 35000 });
  await expect(guest.getByTestId('batch-stage')).toHaveAttribute('data-stage', 'done', { timeout: 35000 });

  // 5. Check Sender UI:
  // - Header stage badge must say 'Đã gửi xong toàn bộ'
  await expect(owner.getByTestId('batch-stage')).toHaveText('Đã gửi xong toàn bộ');

  // - Summary must say '2/2 file đã gửi' (NOT 'file đã lưu')
  await expect(owner.getByTestId('batch-progress')).toContainText('2/2 file đã gửi');

  // - Each item in list on sender must show 'Đã gửi' (NOT 'Đã lưu')
  const ownerStates = owner.locator('.compact-batch-list .batch-item-state');
  await expect(ownerStates).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    await expect(ownerStates.nth(i)).toHaveText('Đã gửi');
  }

  // - Sender must NOT show '✓ Đã dọn dẹp' badge anywhere
  await expect(owner.locator('.auto-cleaned-badge')).toHaveCount(0);

  // - Receiver on the other hand must show 'file đã nhận' and no auto-cleaned badge
  await expect(guest.getByTestId('batch-progress')).toContainText('2/2 file đã nhận');
  await expect(guest.locator('.auto-cleaned-badge')).toHaveCount(0);

  // 6. Test 'Xem trước' (Preview) button on Sender:
  // Preview button should be visible for sample_photo.png
  const previewButtons = owner.getByTestId('preview-button');
  await expect(previewButtons.first()).toBeVisible();
  await previewButtons.first().click();

  // Modal must open and display the image preview
  const modal = owner.locator('.media-preview-dialog');
  await expect(modal).toBeVisible();
  await expect(modal.locator('img')).toBeVisible();
  await expect(modal.getByText('sample_photo.png')).toBeVisible();

  // Close modal
  await modal.getByRole('button', { name: /Đóng/ }).click();
  await expect(modal).not.toBeVisible();
});
