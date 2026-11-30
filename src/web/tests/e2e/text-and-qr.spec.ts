import { test, expect } from '../harness/fixtures/local-app';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified
} from '../harness/fixtures/ui-transfer';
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

  await owner.getByRole('tab', { name: /Send Message/ }).click();

  const testMessage = 'Xin chào PeerDrop! 🚀✨ Multi-byte test';
  const textarea = owner.getByPlaceholder('Type or paste text / link to send directly...');
  await expect(textarea).toBeVisible();
  await textarea.fill(testMessage);

  const sendBtn = owner
    .getByRole('button', { name: /Send text/i })
    .or(owner.getByTestId('send-text-btn'))
    .first();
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

  const copyBtn = guest
    .getByRole('button', { name: /Copy/ })
    .or(guest.getByTestId('copy-received-text-btn'))
    .first();
  await expect(copyBtn).toBeVisible();
  await copyBtn.click();

  await expect(copyBtn).toHaveText(/Copied!/);
  expect(await guest.evaluate(() => Reflect.get(window, '__lastCopiedText__'))).toBe(testMessage);
});

test('direct_join_quick_pair_end_to_end', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner, guest } = peers;

  const quickPairCheckbox = owner
    .getByRole('checkbox', { name: /Quick pair/ })
    .or(owner.locator('input[type="checkbox"]'))
    .first();
  await expect(quickPairCheckbox).toBeVisible();
  await expect(quickPairCheckbox).toBeChecked();

  await owner.getByRole('button', { name: 'Create Session' }).click();
  const code = (await owner.getByTestId('pair-code').innerText()).trim();
  expect(code).toMatch(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);

  const joinRegion = guest.getByRole('region', { name: 'Join', exact: true });
  const input = joinRegion.getByLabel('Enter 5-character code', { exact: true });
  await input.fill(code);
  await joinRegion.getByRole('button', { name: 'Join', exact: true }).click();

  await expect(owner.getByTestId('approve-peer')).toHaveCount(0);
  await expect(owner.getByTestId('pending-peer')).toHaveCount(0);
  await expect(owner.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  await expect(owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {
    timeout: 25000
  });
  await expect(guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {
    timeout: 25000
  });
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

  const closeBtn = dialog.getByRole('button', { name: '✕ Close' });
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();

  await expect(dialog).not.toBeVisible();

  // Also verify closing via backdrop click and Escape key
  await previewBtn.click();
  await expect(dialog).toBeVisible();
  await dialog.click({ position: { x: 10, y: 10 } });
  await expect(dialog).not.toBeVisible();

  await previewBtn.click();
  await expect(dialog).toBeVisible();
  await peers.guest.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

test('text_preview_escapes_script_and_pdf_preview_uses_unsandboxed_blob_iframe', async ({
  app
}) => {
  const peers = await pairUi(app);
  await fs.mkdir(app.artifactRoot, { recursive: true });
  const evilPath = path.join(app.artifactRoot, 'evil.txt');
  const payload = '<script>window.__xssExecuted = true;</script>';
  await fs.writeFile(evilPath, payload, 'utf8');

  await chooseAndOffer(peers.owner, evilPath);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));

  await peers.guest.getByTestId('preview-button').click();
  const dialog = peers.guest.getByTestId('media-preview-dialog');
  await expect(dialog).toBeVisible();
  const pre = dialog.getByTestId('media-preview-text');
  await expect(pre).toHaveText(payload);
  await expect(dialog.locator('iframe')).toHaveCount(0);
  expect(await peers.guest.evaluate(() => Reflect.get(window, '__xssExecuted'))).toBeUndefined();
  await peers.guest.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();

  const pdfPath = path.join(app.artifactRoot, 'sample.pdf');
  const minimalPdf = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
  await fs.writeFile(pdfPath, minimalPdf, 'utf8');
  await peers.owner.getByRole('button', { name: 'Start new transfer' }).click();
  await chooseAndOffer(peers.owner, pdfPath);
  await acceptBatch(peers.guest);
  await Promise.all([peers.owner, peers.guest].map(expectVerified));

  await peers.guest.getByTestId('preview-button').click();
  await expect(dialog).toBeVisible();
  const frame = dialog.locator('iframe');
  await expect(frame).toBeVisible();
  expect(await frame.getAttribute('sandbox')).toBeNull();
  expect(await frame.getAttribute('src')).toMatch(/^blob:/);
  await expect(dialog.getByRole('link', { name: 'Download file' })).toBeVisible();
});

test('qr_zoom_modal_click_dismiss', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner } = peers;

  await owner.getByRole('button', { name: 'Create Session' }).click();

  const qr = owner.getByTestId('pair-qr');
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute('src', /^data:image\/png/);

  await qr.click();

  const qrDialog = owner.getByRole('dialog', { name: 'Pairing QR code' });
  await expect(qrDialog).toBeVisible();
  await expect(qrDialog.locator('img')).toBeVisible();

  const closeBtn = qrDialog.getByRole('button', { name: 'Close' });
  await closeBtn.click();
  await expect(qrDialog).not.toBeVisible();

  await qr.click();
  await expect(qrDialog).toBeVisible();

  await owner.mouse.click(10, 10);
  await expect(qrDialog).not.toBeVisible();
});

test('language_switcher_toggles_between_en_and_vi_and_persists_across_reload', async ({ app }) => {
  const { owner } = await app.createPeers();
  const toggle = owner.getByTestId('lang-toggle');

  await expect(toggle).toHaveText('EN');
  await expect(owner.getByRole('button', { name: 'Create Session' })).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveText('VI');
  await expect(owner.getByRole('button', { name: 'Tạo phiên' })).toBeVisible();

  await owner.reload();
  await expect(owner.getByTestId('lang-toggle')).toHaveText('VI');
  await expect(owner.getByRole('button', { name: 'Tạo phiên' })).toBeVisible();

  await owner.getByTestId('lang-toggle').click();
  await expect(owner.getByTestId('lang-toggle')).toHaveText('EN');
  await expect(owner.getByRole('button', { name: 'Create Session' })).toBeVisible();
});

test('ux_device_sync_invite_copy_shortcut_and_toast_dismiss', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner, guest } = peers;

  // 1. Header inline edit syncs to PairingPanel Device name input
  await owner.locator('.device-pill').click();
  const headerInput = owner.getByLabel('Edit device name', { exact: true });
  await expect(headerInput).toBeVisible();
  await headerInput.fill('Studio Desktop');
  await headerInput.press('Enter');
  await expect(owner.locator('.device-pill-name')).toHaveText('Studio Desktop');
  await expect(owner.getByLabel('Device name', { exact: true })).toHaveValue('Studio Desktop');

  // Typing in PairingPanel input syncs back to Header pill
  await owner.getByLabel('Device name', { exact: true }).fill('Owner Desk');
  await expect(owner.locator('.device-pill-name')).toHaveText('Owner Desk');

  // 2. Copy code & copy invite link buttons
  await owner.bringToFront().catch(() => {});
  await peers.ownerContext.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await owner.evaluate(() => {
    const original = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text: string) => {
      Reflect.set(window, '__lastCopiedInvite__', text);
      try {
        if (original) await original(text);
      } catch {
        // Headless fallback
      }
    };
  });

  await owner.getByRole('button', { name: 'Create Session' }).click();
  const code = (await owner.getByTestId('pair-code').innerText()).trim();
  const inviteHref = (await owner.getByTestId('invitation-link').getAttribute('href'))!;

  await owner.getByTestId('copy-pair-code').click();
  await expect(owner.getByTestId('copy-pair-code')).toContainText('Copied!');
  expect(await owner.evaluate(() => Reflect.get(window, '__lastCopiedInvite__'))).toBe(code);

  await owner.getByTestId('copy-invite-link').click();
  await expect(owner.getByTestId('copy-invite-link')).toContainText('Copied!');
  expect(await owner.evaluate(() => Reflect.get(window, '__lastCopiedInvite__'))).toBe(inviteHref);

  // Pair via invite link and verify connected
  await guest.goto(inviteHref);
  await expect(owner.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {
    timeout: 25000
  });
  await expect(guest.getByTestId('connection-state')).toHaveAttribute('data-state', 'connected', {
    timeout: 25000
  });

  // 3. Ctrl+Enter sends text & dismiss button closes toast on File tab
  await owner.getByRole('tab', { name: /Send Message/ }).click();
  const textarea = owner.getByPlaceholder('Type or paste text / link to send directly...');
  await textarea.fill('Shortcut message test');
  await textarea.press('Control+Enter');
  await expect(textarea).toHaveValue('');

  const toast = guest.getByTestId('received-text-container');
  await expect(toast).toBeVisible({ timeout: 15000 });
  await expect(toast.locator('.text-share-content')).toHaveText('Shortcut message test');
  await guest.getByTestId('dismiss-toast-btn').click();
  await expect(toast).toHaveCount(0);
});
