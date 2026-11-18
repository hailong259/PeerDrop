import {test,expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified,storedFile} from '../harness/fixtures/ui-transfer';

test('received_100_percent_is_not_durable_or_saved_and_both_peers_see_live_progress',async({app})=>{
  app.beforePeerLoad=page=>page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{stallStorage:true}));
  const fixture=await createFileFixture(app.artifactRoot,1048576);const peers=await pairUi(app);await chooseAndOffer(peers.owner,fixture.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-received',String(fixture.size));await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable','0');
  await expect(peers.owner.getByTestId('transfer-counters')).toHaveAttribute('data-received',String(fixture.size));await expect(peers.owner.getByTestId('transfer-counters')).toHaveAttribute('data-durable','0');
  await expect(peers.guest.getByRole('progressbar',{name:'Đã nhận',exact:true})).toHaveAttribute('value','100');await expect(peers.guest.getByRole('progressbar',{name:'Đã lưu an toàn',exact:true})).toHaveAttribute('value','0');
  await expect(peers.guest.getByTestId('transfer-stage')).not.toHaveAttribute('data-stage','saved');
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext,app.origin,'fixture.bin')).toEqual({stage:'verified',size:fixture.size,hash:fixture.sha256});
});
test('user_can_pause_and_continue_current_file_while_native_storage_is_waiting',async({app})=>{
  app.beforePeerLoad=page=>page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{stallStorage:true}));
  const fixture=await createFileFixture(app.artifactRoot,8*1048576);const peers=await pairUi(app);await chooseAndOffer(peers.owner,fixture.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();
  await expect.poll(()=>peers.guest.getByTestId('transfer-counters').getAttribute('data-received').then(Number)).toBeGreaterThan(0);
  await peers.owner.getByRole('button',{name:'Tạm dừng',exact:true}).click();
  for(const page of [peers.owner,peers.guest]){await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage','paused');await expect(page.getByTestId('eta')).toHaveText('—');}
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());await peers.owner.getByRole('button',{name:'Tiếp tục',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext,app.origin,'fixture.bin')).toEqual({stage:'verified',size:fixture.size,hash:fixture.sha256});
});
