import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  pairUi,
  chooseAndOffer,
  acceptBatch,
  expectVerified,
  storedFile
} from '../harness/fixtures/ui-transfer';

test('desktop_direct_disk_stream_auto_saves_and_shows_folder_name', async ({ app }) => {
  const source = await createFileFixture(app.artifactRoot, 65536, 'vgo-photo.jpg');
  const peers = await pairUi(app);

  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('vgo-photo.jpg');

  // Accept with native directory picker simulation
  await acceptBatch(peers.guest);

  await Promise.all([peers.owner, peers.guest].map(expectVerified));

  // Verify file status
  await expect(peers.guest.getByTestId('batch-stage')).toHaveText('All files received');
  await expect(peers.guest.getByTestId('active-file-name')).toHaveText('vgo-photo.jpg');
  await expect(peers.guest.locator('.auto-cleaned-badge')).toHaveCount(0);

  // Verify saved folder name is displayed on desktop completion without misleading picker buttons
  await expect(peers.guest.getByText(/Save folder:\s*peerdrop-receive-sandbox/)).toBeVisible();
  await expect(peers.guest.getByRole('button', { name: /Open save folder/ })).toHaveCount(0);

  // Verify that "Manage local data" accordion is completely gone
  await expect(peers.guest.getByText('Manage local data', { exact: true })).toHaveCount(0);

  // Verify the file was stored with correct size and sha256
  const saved = await storedFile(peers.guestContext, app.origin, 'vgo-photo.jpg');
  expect(saved).toEqual({ stage: 'saved', size: source.size, hash: source.sha256 });
});

test('mobile_ram_blob_fallback_triggers_sequential_download', async ({ app }) => {
  const source = await createFileFixture(app.artifactRoot, 16384, 'mobile-doc.pdf');
  const peers = await pairUi(app);

  // Set guest to unsupported directory mode (mobile simulation)
  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.set(globalThis, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
  });

  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('mobile-doc.pdf');

  // On mobile without directory picker, button says "Accept & Download"
  const acceptDownloadBtn = peers.guest.getByRole('button', {
    name: 'Accept & Download',
    exact: true
  });
  await expect(acceptDownloadBtn).toBeVisible();
  await acceptDownloadBtn.click();

  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  await expect(peers.guest.getByTestId('batch-stage')).toHaveText('All files received');
  await expect(peers.guest.getByTestId('active-file-name')).toHaveText('mobile-doc.pdf');
});

test('mobile_opfs_fallback_transfers_file_greater_than_10mb', async ({ app }) => {
  test.setTimeout(90000);
  const source = await createFileFixture(app.artifactRoot, 15 * 1048576, 'mobile-large.bin');
  const peers = await pairUi(app);

  await peers.guest.evaluate(() => {
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.set(globalThis, '__PEERDROP_TEST_DIRECTORY_MODE__', 'unsupported');
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
  });

  await chooseAndOffer(peers.owner, source.path);
  await expect(peers.guest.getByTestId('incoming-name')).toHaveText('mobile-large.bin');

  const acceptDownloadBtn = peers.guest.getByRole('button', {
    name: 'Accept & Download',
    exact: true
  });
  await expect(acceptDownloadBtn).toBeVisible();
  await acceptDownloadBtn.click();

  await Promise.all([peers.owner, peers.guest].map(expectVerified));
  await expect(peers.guest.getByTestId('batch-stage')).toHaveText('All files received');
  await expect(peers.guest.getByTestId('active-file-name')).toHaveText('mobile-large.bin');
  expect(await storedFile(peers.guestContext, app.origin, 'mobile-large.bin')).toEqual({
    stage: 'export-pending',
    size: source.size,
    hash: source.sha256
  });
});
