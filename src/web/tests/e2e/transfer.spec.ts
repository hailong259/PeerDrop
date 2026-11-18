import {test,expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified,storedFile,observeNativeSends} from '../harness/fixtures/ui-transfer';
import {collectDownload} from '../harness/fixtures/native-export';
import path from 'node:path';

test('consent_transfer_verifies_persisted_bytes_then_allows_reverse_direction',async({app},testInfo)=>{
  const source=await createFileFixture(app.artifactRoot,8*1048576,'Ảnh.bin');const reverse=await createFileFixture(app.artifactRoot,8193,'reverse.bin');const peers=await pairUi(app);
  await chooseAndOffer(peers.owner,source.path);await expect(peers.guest.getByTestId('incoming-name')).toHaveText('Ảnh.bin');
  await expect(peers.owner.getByRole('button',{name:'Gửi file',exact:true})).toBeDisabled();await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();
  await Promise.all([peers.owner,peers.guest].map(expectVerified));expect(await storedFile(peers.guestContext,app.origin,'Ảnh.bin')).toEqual({stage:'verified',size:source.size,hash:source.sha256});
  await testInfo.attach('verified-transfer',{body:await peers.guest.screenshot({fullPage:true}),contentType:'image/png'});
  const artifact=await collectDownload(peers.guest,path.join(app.artifactRoot,'completed-download.bin'),()=>peers.guest.getByTestId('history-row').getByRole('button',{name:'Tải xuống',exact:true}).click());expect(artifact.sha256).toBe(source.sha256);expect(artifact.size).toBe(source.size);
  await peers.guest.getByRole('button',{name:'Xác nhận đã lưu',exact:true}).click();await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','saved');
  await chooseAndOffer(peers.guest,reverse.path);await peers.owner.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.ownerContext,app.origin,'reverse.bin')).toEqual({stage:'verified',size:reverse.size,hash:reverse.sha256});
});
test('rejecting_consent_sends_no_data_and_creates_no_partial',async({app})=>{
  app.beforePeerLoad=observeNativeSends;const fixture=await createFileFixture(app.artifactRoot,1048576);const peers=await pairUi(app);await chooseAndOffer(peers.owner,fixture.path);
  await peers.guest.getByRole('button',{name:'Từ chối file',exact:true}).click();
  await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute('data-stage','cancelled');
  expect(await peers.owner.evaluate(()=>Reflect.get(window,'__PEERDROP_OBSERVED__').binary)).toBe(0);expect(await storedFile(peers.guestContext,app.origin,'fixture.bin')).toBeNull();
});
