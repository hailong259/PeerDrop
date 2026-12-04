import { test, expect } from '../harness/fixtures/local-app';

test('invitation_link_auto_requests_once_and_waits_for_owner', async ({ app }) => {
  const { owner, guest } = await app.createPeers();
  await owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await owner.getByRole('button', { name: 'Create Session' }).click();
  const link = (await owner.getByTestId('invitation-link').getAttribute('href'))!;
  let requests = 0;
  guest.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/join-requests')
      requests++;
  });
  await guest.goto(link);
  await expect(guest).toHaveURL(app.origin + '/');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  expect(requests).toBe(1);
  await expect(owner.getByTestId('pending-peer')).toHaveCount(1);
  await guest.reload();
  await expect(guest.getByTestId('control-status')).toHaveAttribute('data-state', 'connected');
  expect(requests).toBe(1);
});

test('camera_qr_auto_requests_without_navigation', async ({ app }) => {
  const { owner, guest } = await app.createPeers();
  await owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await owner.getByRole('button', { name: 'Create Session' }).click();
  const qr = owner.getByTestId('pair-qr');
  await expect(qr).toHaveAttribute('src', /^data:image\/png/);
  const source = (await qr.getAttribute('src'))!;
  await guest.evaluate(png => Reflect.set(window, '__PEERDROP_TEST_QR_PNG__', png), source);
  let navigated = false;
  guest.on('framenavigated', frame => {
    if (frame === guest.mainFrame()) navigated = true;
  });
  await guest.getByRole('button', { name: 'Scan QR with camera' }).click();
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  expect(navigated).toBe(false);
  await owner.getByTestId('approve-peer').click();
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
});

test('cancelling_pending_camera_permission_stops_a_late_stream', async ({ app }) => {
  test.setTimeout(60000);
  const { guest } = await app.createPeers();
  await expect(guest.getByTestId('control-status')).toHaveAttribute('data-state', 'connected', {
    timeout: 20000
  });
  await guest.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () =>
      new Promise(resolve => {
        Reflect.set(window, 'resolveCamera', () =>
          resolve({
            getTracks: () => [{ stop: () => Reflect.set(window, 'stoppedLateCamera', true) }]
          } as unknown as MediaStream)
        );
      });
  });
  await guest.getByRole('button', { name: 'Scan QR with camera' }).click();
  await expect
    .poll(() => guest.evaluate(() => typeof Reflect.get(window, 'resolveCamera')))
    .toBe('function');
  await guest.getByRole('button', { name: 'Cancel scan' }).click();
  await guest.evaluate(() => Reflect.get(window, 'resolveCamera')());
  await expect
    .poll(() => guest.evaluate(() => Reflect.get(window, 'stoppedLateCamera')))
    .toBe(true);
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'idle');
});

test('qr_scanner_modal_opens_with_viewfinder_and_switches_to_manual_code', async ({
  app
}, testInfo) => {
  const { guest } = await app.createPeers();
  await expect(guest.getByTestId('control-status')).toHaveAttribute('data-state', 'connected', {
    timeout: 20000
  });
  await guest.evaluate(() => {
    HTMLMediaElement.prototype.play = async () => {};
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = new MediaStream();
      Object.defineProperty(stream, 'getTracks', {
        value: () => [{ stop: () => Reflect.set(window, 'stoppedModalCamera', true) }]
      });
      return stream;
    };
  });

  await guest.getByRole('button', { name: 'Scan QR with camera' }).click();
  const dialog = guest.getByTestId('qr-scanner-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel scan' })).toBeVisible();

  const escHint = dialog.getByText('Press Esc to close');
  if (testInfo.project.name === 'chromium-mobile') {
    await expect(escHint).toBeHidden();

    // Drag up on header/handle expands sheet to fullscreen
    const handleBtn = dialog.getByRole('button', { name: 'Expand scanner to fullscreen' });
    await expect(handleBtn).toBeVisible();
    const box = (await handleBtn.boundingBox())!;
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await guest.mouse.move(startX, startY);
    await guest.mouse.down();
    await guest.mouse.move(startX, startY - 120, { steps: 6 });
    await guest.mouse.up();
    await expect(dialog).toHaveAttribute('data-expanded', 'true');
    const viewport = guest.viewportSize()!;
    await expect
      .poll(async () => (await dialog.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(viewport.height - 2);

    // Drag down collapses back to compact sheet
    const collapseBtn = dialog.getByRole('button', { name: 'Collapse scanner sheet' });
    const collapseBox = (await collapseBtn.boundingBox())!;
    await guest.mouse.move(
      collapseBox.x + collapseBox.width / 2,
      collapseBox.y + collapseBox.height / 2
    );
    await guest.mouse.down();
    await guest.mouse.move(collapseBox.x + collapseBox.width / 2, collapseBox.y + 90, { steps: 6 });
    await guest.mouse.up();
    await expect(dialog).toHaveAttribute('data-expanded', 'false');
  } else {
    await expect(escHint).toBeVisible();
  }

  await dialog.getByRole('button', { name: 'Enter 5-character code instead' }).click();
  await expect(dialog).not.toBeVisible();
  await expect
    .poll(() => guest.evaluate(() => Reflect.get(window, 'stoppedModalCamera')))
    .toBe(true);
  await expect(guest.getByLabel('Enter 5-character code', { exact: true })).toBeFocused();
});
