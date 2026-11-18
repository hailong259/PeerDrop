import { test,expect } from '../harness/fixtures/local-app';
import jsQR from 'jsqr';
import {PNG} from 'pngjs';

test('two_devices_pair_only_after_owner_approval',async({app})=>{
  const peers=await app.createPeers();const {owner,guest}=peers;
  await owner.getByRole('button',{name:'Tạo phiên'}).click();
  const code=await owner.getByTestId('pair-code').innerText();expect(code).toMatch(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
  await guest.getByLabel('Mã ghép đôi').fill(code);await guest.getByRole('button',{name:'Tham gia'}).click();
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state','pending');
  await expect(owner.getByTestId('pending-peer')).toHaveCount(1);
  await owner.getByTestId('approve-peer').click();
  await expect(owner.getByTestId('pair-status')).toHaveAttribute('data-state','paired');
  await expect(guest.getByTestId('pair-status')).toHaveAttribute('data-state','paired');
  expect(peers.ownerSockets.some(url=>url.startsWith('wss:')&&url.includes('/hubs/peer'))).toBe(true);
});

test('third_device_is_denied',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  const code=await peers.owner.getByTestId('pair-code').innerText();
  await peers.guest.getByLabel('Mã ghép đôi').fill(code);await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await peers.owner.getByTestId('approve-peer').click();await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state','paired');
  const third=await app.createExtraPeer('third');await third.getByLabel('Mã ghép đôi').fill(code);await third.getByRole('button',{name:'Tham gia'}).click();
  await expect(third.getByRole('alert')).toHaveAttribute('data-error-code','INVITATION_INVALID');
  await expect(third.getByTestId('pair-status')).not.toHaveAttribute('data-state','paired');
});

test('qr_and_typed_code_join_same_session',async({app},testInfo)=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  const code=await peers.owner.getByTestId('pair-code').innerText();
  const invitation=await peers.owner.getByTestId('invitation-link').getAttribute('href');
  expect(new URL(invitation!).searchParams.get('code')).toBe(code);
  expect(new URL(invitation!).origin).toBe(app.origin);await expect(peers.owner.getByTestId('pair-qr')).toHaveAttribute('src',/^data:image\/png/);
  await testInfo.attach('pairing-invitation',{body:await peers.owner.screenshot(),contentType:'image/png'});
  const image=(await peers.owner.getByTestId('pair-qr').getAttribute('src'))!;
  const png=PNG.sync.read(Buffer.from(image.split(',')[1],'base64'));
  const decoded=jsQR(new Uint8ClampedArray(png.data),png.width,png.height);
  expect(decoded?.data).toBe(invitation);
  const cookie=(await peers.ownerContext.cookies()).find(c=>c.name==='__Host-peerdrop')!;
  expect(invitation).not.toContain(cookie.value);expect(await peers.owner.content()).not.toContain(cookie.value);
  await peers.guest.goto(decoded!.data);await expect(peers.guest).toHaveURL(app.origin+'/');
  await expect(peers.guest.getByLabel('Mã ghép đôi')).toHaveValue(code);
  await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await peers.owner.getByTestId('approve-peer').click();await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state','paired');
});

test('refresh_invalidates_old_code',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  const previous=await peers.owner.getByTestId('pair-code').innerText();await peers.owner.getByRole('button',{name:'Đổi mã'}).click();
  await expect(peers.owner.getByTestId('pair-code')).not.toHaveText(previous);
  await peers.guest.getByLabel('Mã ghép đôi').fill(previous);await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await expect(peers.guest.getByRole('alert')).toHaveAttribute('data-error-code','INVITATION_INVALID');
  await expect(peers.guest.getByRole('alert')).toContainText('Mã mời');
});

test('device_label_is_rendered_as_text',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await peers.guest.getByLabel('Tên thiết bị').fill('<img src=x onerror="window.labelExecuted=true">');
  await peers.guest.getByLabel('Mã ghép đôi').fill(await peers.owner.getByTestId('pair-code').innerText());
  await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await expect(peers.owner.getByTestId('pending-peer')).toContainText('<img src=x onerror="window.labelExecuted=true">');
  expect(await peers.owner.evaluate(()=>Reflect.get(window,'labelExecuted'))).toBeUndefined();
  await expect(peers.owner.getByTestId('pending-peer').locator('img')).toHaveCount(0);
});

test('owner_rejection_resolves_guest_pending_state',async({app})=>{
  const peers=await app.createPeers();await peers.owner.getByRole('button',{name:'Tạo phiên'}).click();
  await peers.guest.getByLabel('Mã ghép đôi').fill(await peers.owner.getByTestId('pair-code').innerText());
  await peers.guest.getByRole('button',{name:'Tham gia'}).click();
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state','pending');
  await peers.owner.getByRole('button',{name:'Từ chối'}).click();
  await expect(peers.guest.getByRole('alert')).toHaveAttribute('data-error-code','OWNER_REJECTED');
  await expect(peers.guest.getByRole('alert')).toContainText('từ chối');
  await expect(peers.guest.getByTestId('pair-status')).toHaveAttribute('data-state','idle');
  await expect(peers.owner.getByTestId('pending-peer')).toHaveCount(0);
});
