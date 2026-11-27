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
