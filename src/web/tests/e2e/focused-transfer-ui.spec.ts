import { test, expect } from '../harness/fixtures/local-app';
import { createFileFixture } from '../harness/fixtures/files';
import {
  acceptBatch,
  chooseAndOffer,
  expectVerified,
  openRecovery,
  pairUi,
  storedFile
} from '../harness/fixtures/ui-transfer';

test('manual_code_and_camera_share_the_join_card', async ({ app }) => {
  const { owner, guest } = await app.createPeers();
  await owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await owner.getByRole('button', { name: 'Create Session' }).click();
  const code = (await owner.getByTestId('pair-code').innerText()).trim();
  const join = guest.getByRole('region', { name: 'Join', exact: true });
  const input = join.getByLabel('Enter 5-character code', { exact: true });
  const submit = join.getByRole('button', { name: 'Join', exact: true });
  const camera = join.getByRole('button', { name: 'Scan QR with camera', exact: true });
  await expect(input).toBeVisible({ timeout: 2500 });
  await expect(camera).toBeEnabled();
  const sent: string[] = [];
  guest.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/join-requests')
      sent.push(request.postDataJSON().code);
  });
  await input.fill('ABC1I');
  await expect(submit).toBeDisabled();
  await input.press('Enter');
  expect(sent).toEqual([]);

  const wrongCode = code === '22222' ? '33333' : '22222';
  await input.fill(wrongCode);
  await submit.click();
  await expect(join.getByRole('alert')).toHaveAttribute('data-error-code', 'INVITATION_INVALID');
  await guest.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () =>
      new Promise(resolve => {
        Reflect.set(window, 'resolveLateCamera', () =>
          resolve({
            getTracks: () => [{ stop: () => Reflect.set(window, 'stoppedLateCamera', true) }]
          } as unknown as MediaStream)
        );
      });
  });
  await camera.click();
  await expect
    .poll(() => guest.evaluate(() => typeof Reflect.get(window, 'resolveLateCamera')))
    .toBe('function');
  await input.fill(' ' + code.toLowerCase() + ' ');
  await input.press('Enter');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  await guest.evaluate(() => Reflect.get(window, 'resolveLateCamera')());
  await expect
    .poll(() => guest.evaluate(() => Reflect.get(window, 'stoppedLateCamera')))
    .toBe(true);
  expect(sent).toEqual([wrongCode, code]);
  await expect(owner.getByTestId('pending-peer')).toHaveCount(1);
  await owner.getByTestId('approve-peer').click();
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
});

test('live_progress_and_controls_are_inside_the_transfer_workspace', async ({ app }) => {
  app.beforePeerLoad = page =>
    page.addInitScript(() =>
      Reflect.set(window, '__PEERDROP_TEST_FAULTS__', { stallStorage: true })
    );
  const peers = await pairUi(app);
  const workspace = peers.guest.getByRole('region', { name: 'File transfer', exact: true });
  await expect(workspace).toBeVisible();
  for (const name of ['File trong trình duyệt', 'Truyền file', 'Thông tin kết nối'])
    await expect(peers.guest.getByText(name, { exact: true })).toHaveCount(0, { timeout: 2500 });
  await expect(peers.guest.getByTestId('resume-banner-region')).toHaveCount(0);
  await expect(workspace.getByTestId('transfer-stage')).toHaveCount(0);
  await expect(workspace.getByTestId('batch-stage')).toHaveCount(0);
  await expect(workspace.getByRole('tablist')).toBeVisible();
  await expect(workspace.getByLabel('Choose files to send', { exact: true })).toBeVisible();
  const source = await createFileFixture(app.artifactRoot, 1048576, 'focused.bin');
  await chooseAndOffer(peers.owner, source.path);
  await expect(workspace.getByTestId('incoming-name')).toHaveText('focused.bin');
  await expect(workspace.getByRole('tablist')).toHaveCount(0);
  await expect(workspace.getByLabel('Choose files to send', { exact: true })).toHaveCount(0);
  await acceptBatch(peers.guest);
  await expect(workspace.getByTestId('active-file-name')).toHaveText('focused.bin');
  await expect(workspace.getByRole('tablist')).toHaveCount(0);
  await expect(
    workspace.getByRole('progressbar', { name: 'Receive progress', exact: true })
  ).toHaveAttribute('value', '100');
  await expect(workspace.getByTestId('transfer-counters')).toHaveAttribute('data-durable', '0');
  await expect(workspace.getByRole('button', { name: '⏸ Pause', exact: true })).toBeVisible();
  await peers.guest.evaluate(() => Reflect.get(window, '__PEERDROP_TEST_STORAGE_RELEASE__')());
  await expectVerified(peers.guest);
  await expect(workspace.getByTestId('batch-stage')).toHaveText('All files received');
  await expect(workspace.getByRole('tablist')).toHaveCount(0);
  await expect(workspace.getByText('Manage local data', { exact: true })).toHaveCount(0);
});

test('unfinished_files_can_be_selected_after_reloading_and_pairing_again', async ({ app }) => {
  test.setTimeout(75000);
  const peers = await app.createPeers();
  const second = await createFileFixture(app.artifactRoot, 1048591, 'file thứ hai.bin', 47);
  const first = await createFileFixture(app.artifactRoot, 1048585, 'file đầu.bin');
  const storage = await peers.guestContext.newPage();
  try {
    await storage.goto(app.origin + '/tests/harness/host.html');
    await storage.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.id = 'partial-source';
      document.body.append(input);
    });
    for (const { path } of [first, second]) {
      await storage.locator('#partial-source').setInputFiles(path);
      await storage.evaluate(async () => {
        const harness = Reflect.get(window, 'peerDropHarness');
        const record = await harness.stageInput('partial-source', 1);
        await harness.storage.close(record.manifest.transferId);
      });
    }
  } finally {
    await storage.close();
  }
  await peers.guest.reload();
  await openRecovery(peers.guest);
  const rows = peers.guest.getByTestId('resume-record');
  const selected = rows
    .filter({ hasText: 'file thứ hai.bin' })
    .getByRole('button', { name: 'Resume download', exact: true });
  await expect(rows).toHaveCount(2);
  await expect(selected).toHaveCount(0);
  await expect(peers.guest.getByTestId('resume-banner-region')).toContainText(
    'Pair again with the sender'
  );

  await pairUi(app, peers);
  const workspace = peers.guest.getByRole('region', { name: 'File transfer', exact: true });
  await expect(workspace.getByTestId('resume-banner-region')).toBeVisible();
  await expect(selected).toBeEnabled();
  await peers.guest.evaluate(() =>
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'cancel')
  );
  await selected.click();
  await expect(peers.owner.getByTestId('resume-source-request')).toHaveCount(0);
  await peers.guest.evaluate(() =>
    Reflect.set(window, '__PEERDROP_TEST_DIRECTORY_MODE__', 'sandbox')
  );
  await selected.click();
  await expect(peers.owner.getByTestId('resume-source-request')).toContainText('file thứ hai.bin');
  await expect(peers.owner.getByRole('tablist')).toHaveCount(0);
  await expect(peers.owner.getByLabel('Choose files to send', { exact: true })).toHaveCount(0);
  await peers.owner
    .getByLabel('Re-select file to resume sending', { exact: true })
    .setInputFiles(second.path);
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage', 'saved', {
    timeout: 30000
  });
  expect(await storedFile(peers.guestContext, app.origin, 'file thứ hai.bin')).toEqual({
    stage: 'saved',
    size: second.size,
    hash: second.sha256
  });
  expect((await storedFile(peers.guestContext, app.origin, 'file đầu.bin'))?.size).toBe(1048576);
});
