import { joinViaInvitation } from '../harness/fixtures/peer-pair';
import { test, expect } from '../harness/fixtures/local-app';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';

test('two_devices_pair_only_after_owner_approval', async ({ app }) => {
  const peers = await app.createPeers();
  const { owner, guest } = peers;
  await owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await owner.getByRole('button', { name: 'Create Session' }).click();
  const code = await owner.getByTestId('pair-code').innerText();
  expect(code).toMatch(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
  await joinViaInvitation(owner, guest);
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  await expect(owner.getByTestId('pending-peer')).toHaveCount(1);
  await owner.getByTestId('approve-peer').click();
  await expect(owner.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  expect(peers.ownerSockets.some(url => url.startsWith('wss:') && url.includes('/hubs/peer'))).toBe(
    true
  );
});

test('third_device_is_denied', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  const code = await peers.owner.getByTestId('pair-code').innerText();
  await joinViaInvitation(peers.owner, peers.guest);
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
  const third = await app.createExtraPeer('third');
  await third.goto(app.origin + '/?code=' + code);
  await expect(third.getByRole('alert')).toHaveAttribute('data-error-code', 'INVITATION_INVALID');
  await expect(third.getByTestId('pair-status')).not.toHaveAttribute('data-state', 'paired');
});

test('qr_encodes_canonical_invitation_and_joins_same_session', async ({ app }, testInfo) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  const code = await peers.owner.getByTestId('pair-code').innerText();
  const invitation = await peers.owner.getByTestId('invitation-link').getAttribute('href');
  expect(new URL(invitation!).searchParams.get('code')).toBe(code);
  expect(new URL(invitation!).origin).toBe(app.origin);
  await expect(peers.owner.getByTestId('pair-qr')).toHaveAttribute('src', /^data:image\/png/);
  await testInfo.attach('pairing-invitation', {
    body: await peers.owner.screenshot(),
    contentType: 'image/png'
  });
  const image = (await peers.owner.getByTestId('pair-qr').getAttribute('src'))!;
  const base64Data = image.split(',')[1] ?? '';
  const png = PNG.sync.read(Buffer.from(base64Data, 'base64'));
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  expect(decoded?.data).toBe(invitation);
  const cookie = (await peers.ownerContext.cookies()).find(c => c.name === '__Host-peerdrop')!;
  expect(invitation).not.toContain(cookie.value);
  expect(await peers.owner.content()).not.toContain(cookie.value);
  await peers.guest.goto(decoded!.data);
  await expect(peers.guest).toHaveURL(app.origin + '/');
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  await peers.owner.getByTestId('approve-peer').click();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'paired');
});

test('refresh_invalidates_old_code', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  const previous = await peers.owner.getByTestId('pair-code').innerText();
  await peers.owner.getByRole('button', { name: 'Refresh code' }).click();
  await expect(peers.owner.getByTestId('pair-code')).not.toHaveText(previous);
  await peers.guest.goto(app.origin + '/?code=' + previous);
  await expect(peers.guest.getByRole('alert')).toHaveAttribute(
    'data-error-code',
    'INVITATION_INVALID'
  );
  await expect(peers.guest.getByRole('alert')).toContainText('Invitation code');
});

test('device_label_is_rendered_as_text', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await peers.guest
    .getByLabel('Device name')
    .fill('<img src=x onerror="window.labelExecuted=true">');
  await joinViaInvitation(peers.owner, peers.guest);
  await expect(peers.owner.getByTestId('pending-peer')).toContainText(
    '<img src=x onerror="window.labelExecuted=true">'
  );
  expect(await peers.owner.evaluate(() => Reflect.get(window, 'labelExecuted'))).toBeUndefined();
  await expect(peers.owner.getByTestId('pending-peer').locator('img')).toHaveCount(0);
});

test('owner_rejection_resolves_guest_pending_state', async ({ app }) => {
  const peers = await app.createPeers();
  await peers.owner.getByRole('checkbox', { name: /Quick pair/ }).uncheck();
  await peers.owner.getByRole('button', { name: 'Create Session' }).click();
  await joinViaInvitation(peers.owner, peers.guest);
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'pending');
  await peers.owner.getByRole('button', { name: 'Decline' }).click();
  await expect(peers.guest.getByRole('alert')).toHaveAttribute('data-error-code', 'OWNER_REJECTED');
  await expect(peers.guest.getByRole('alert')).toContainText('declined');
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state', 'idle');
  await expect(peers.owner.getByTestId('pending-peer')).toHaveCount(0);
});
