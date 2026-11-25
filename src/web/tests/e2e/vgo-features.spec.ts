import { test, expect } from '../harness/fixtures/local-app';
import { pairUi, chooseAndOffer, acceptBatch, expectVerified, openLocalFiles } from '../harness/fixtures/ui-transfer';
import { PNG } from 'pngjs';
import fs from 'node:fs/promises';
import path from 'node:path';

async function createPngFixture(directory: string, name = 'test.png', width = 64, height = 64) {
  await fs.mkdir(directory, { recursive: true });
  const filename = path.join(directory, name);
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      png.data[idx] = 255;
      png.data[idx + 1] = 120;
      png.data[idx + 2] = 60;
      png.data[idx + 3] = 255;
    }
  }
  const buffer = PNG.sync.write(png);
  await fs.writeFile(filename, buffer);
  return { path: filename, size: buffer.length };
}

test('text_share_end_to_end', async ({ app }) => {
  const peers = await pairUi(app);
  const { owner, guest } = peers;

  await owner.getByRole('tab', { name: /Gửi Tin nhắn/ }).click();

  const testMessage = 'Xin chào PeerDrop! 🚀✨ Multi-byte test';
  const textarea = owner.getByPlaceholder('Nhập hoặc dán văn bản / liên kết cần gửi trực tiếp...');
  await expect(textarea).toBeVisible();
  await textarea.fill(testMessage);

  const sendBtn = owner.getByRole('button', { name: /Gửi văn bản/ }).or(owner.getByTestId('send-text-btn')).first();
  await expect(sendBtn).toBeEnabled();
  await sendBtn.click();

  const receivedContainer = guest.getByTestId('received-text-container');
  await expect(receivedContainer).toBeVisible({ timeout: 15000 });
  await expect(receivedContainer.locator('.text-share-content')).toHaveText(testMessage);

  await guest.bringToFront().catch(() => {});
  await peers.guestContext.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await guest.evaluate(() => {
    const original = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text: string) => {
      Reflect.set(window, '__lastCopiedText__', text);
      try {
        if (original) await original(text);
      } catch {
        // Fallback for headless environments where document focus is absent
      }
    };
  });

  const copyBtn = guest.getByRole('button', { name: /Sao chép/ }).or(guest.getByTestId('copy-received-text-btn')).first();
  await expect(copyBtn).toBeVisible();
  await copyBtn.click();

  await expect(copyBtn).toHaveText(/Đã chép!/);
  expect(await guest.evaluate(() => Reflect.get(window, '__lastCopiedText__'))).toBe(testMessage);
});

test('direct_join_quick_pair_end_to_end', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner, guest } = peers;

  const quickPairCheckbox = owner.getByRole('checkbox', { name: /Ghép đôi nhanh/ }).or(owner.locator('input[type="checkbox"]')).first();
  await expect(quickPairCheckbox).toBeVisible();
  await quickPairCheckbox.check();
  await expect(quickPairCheckbox).toBeChecked();

  await owner.getByRole('button', { name: 'Tạo phiên' }).click();
  const code = (await owner.getByTestId('pair-code').innerText()).trim();
  expect(code).toMatch(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);

  const joinRegion = guest.getByRole('region', { name: 'Tham gia', exact: true });
  const input = joinRegion.getByLabel('Nhập mã 5 ký tự', { exact: true });
  await input.fill(code);
  await joinRegion.getByRole('button', { name: 'Tham gia', exact: true }).click();

  await expect(owner.getByTestId('approve-peer')).toHaveCount(0);
  await expect(owner.getByTestId('pending-peer')).toHaveCount(0);
  await expect(owner.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  await expect(owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', { timeout: 25000 });
  await expect(guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', { timeout: 25000 });
  await expect(owner.getByTestId('approve-peer')).toHaveCount(0);
  await expect(owner.getByTestId('pending-peer')).toHaveCount(0);
});

test('media_preview_modal_end_to_end', async ({ app }) => {
  const peers = await pairUi(app);
  const source = await createPngFixture(app.artifactRoot, 'test.png', 64, 64);

  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('test.png');
  await acceptBatch(peers.guest);

  await Promise.all([peers.owner, peers.guest].map(expectVerified));

  const previewBtn = peers.guest.getByTestId('preview-button');
  await expect(previewBtn).toBeVisible();
  await previewBtn.click();

  const dialog = peers.guest.getByTestId('media-preview-dialog');
  await expect(dialog).toBeVisible();
  const img = dialog.locator('img');
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute('alt', 'test.png');

  const closeBtn = dialog.getByRole('button', { name: '✕ Đóng' });
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();

  await expect(dialog).not.toBeVisible();

  // Also verify closing via backdrop click
  await previewBtn.click();
  await expect(dialog).toBeVisible();
  await dialog.click({ position: { x: 10, y: 10 } });
  await expect(dialog).not.toBeVisible();
});

test('qr_zoom_modal_click_dismiss', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner } = peers;

  await owner.getByRole('button', { name: 'Tạo phiên' }).click();

  const qr = owner.getByTestId('pair-qr');
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute('src', /^data:image\/png/);

  await qr.click();

  const qrDialog = owner.getByRole('dialog', { name: 'QR ghép đôi' });
  await expect(qrDialog).toBeVisible();
  await expect(qrDialog.locator('img')).toBeVisible();

  const closeBtn = qrDialog.getByRole('button', { name: 'Đóng' });
  await closeBtn.click();
  await expect(qrDialog).not.toBeVisible();

  await qr.click();
  await expect(qrDialog).toBeVisible();

  await owner.mouse.click(10, 10);
  await expect(qrDialog).not.toBeVisible();
});
