import {test,expect} from '../harness/fixtures/local-app';
import type {LocalApp} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified,storedFile,observeNativeSends} from '../harness/fixtures/ui-transfer';
async function stalled(app:LocalApp){
  app.beforePeerLoad=async page=>{await observeNativeSends(page);await page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{stallStorage:true,stallAfterBytes:1048576}));};
  const fixture=await createFileFixture(app.artifactRoot,8*1048576,'outage.bin');const peers=await pairUi(app);await chooseAndOffer(peers.owner,fixture.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();
  await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable','1048576');return {peers,fixture};
}
test('backend_restart_keeps_current_file_and_both_progress_views_running',async({app})=>{
  test.setTimeout(90000);const {peers,fixture}=await stalled(app);const frontendPid=app.frontend.pid;
  await app.backend.restart();expect(app.frontend.pid).toBe(frontendPid);
  for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state','connected');
  expect(await peers.owner.evaluate(()=>Reflect.get(window,'__PEERDROP_OBSERVED__').channels[0].readyState)).toBe('open');
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());
  for(const page of [peers.owner,peers.guest])await expect.poll(()=>page.getByTestId('transfer-counters').getAttribute('data-durable').then(Number)).toBeGreaterThan(1048576);
  await Promise.all([peers.owner,peers.guest].map(expectVerified));expect(await storedFile(peers.guestContext,app.origin,'outage.bin')).toEqual({stage:'verified',size:fixture.size,hash:fixture.sha256});
  await expect(peers.owner.getByRole('button',{name:'Gửi file',exact:true})).toBeDisabled();
  for(const page of [peers.owner,peers.guest])await page.getByRole('button',{name:'Ghép đôi phiên mới',exact:true}).click();
  await pairUi(app,peers);const next=await createFileFixture(app.artifactRoot,17,'fresh.bin');await chooseAndOffer(peers.owner,next.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext,app.origin,'fresh.bin')).toEqual({stage:'verified',size:next.size,hash:next.sha256});
});
test('restored_signaling_with_missing_session_does_not_interrupt_channel',async({app})=>{
  const {peers,fixture}=await stalled(app);await app.backend.restart();
  for(const page of [peers.owner,peers.guest]){await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state','connected');await page.getByRole('button',{name:'Thử lại kết nối',exact:true}).click();}
  await expect(peers.owner.getByRole('button',{name:'Ghép đôi phiên mới',exact:true})).toBeDisabled();expect(await peers.owner.evaluate(()=>Reflect.get(window,'__PEERDROP_OBSERVED__').channels[0].readyState)).toBe('open');
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext,app.origin,'outage.bin')).toEqual({stage:'verified',size:fixture.size,hash:fixture.sha256});
});
test('local_cancel_closes_native_channel_while_backend_is_down_and_keeps_partial',async({app})=>{
  const {peers}=await stalled(app);await app.backend.stop();await expect(peers.owner.getByTestId('control-status')).not.toHaveAttribute('data-state','connected');
  await peers.owner.getByRole('button',{name:'Dừng và giữ phần đã nhận',exact:true}).click();await expect(peers.owner.getByTestId('transfer-stage')).toHaveAttribute('data-stage','cancelled');
  await expect.poll(()=>peers.owner.evaluate(()=>Reflect.get(window,'__PEERDROP_OBSERVED__').channels[0].readyState)).toBe('closed');await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','cancelled');
  await expect(peers.guest.getByTestId('history-row')).toHaveCount(1);
});
for(const mode of ['session','credential'] as const)test(`${mode}_expiry_keeps_approved_current_file_running`,async({app})=>{
  test.setTimeout(75000);const {peers,fixture}=await stalled(app);await app.backend.advanceClock(mode==='session'?660:90000);
  for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state','connected',{timeout:30000});
  expect(await peers.owner.evaluate(()=>Reflect.get(window,'__PEERDROP_OBSERVED__').channels[0].readyState)).toBe('open');
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());await Promise.all([peers.owner,peers.guest].map(expectVerified));
  expect(await storedFile(peers.guestContext,app.origin,'outage.bin')).toEqual({stage:'verified',size:fixture.size,hash:fixture.sha256});await expect(peers.owner.getByRole('button',{name:'Gửi file',exact:true})).toBeDisabled();
});
