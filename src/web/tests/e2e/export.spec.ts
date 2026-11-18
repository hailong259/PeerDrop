import {test,expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified,storedFile} from '../harness/fixtures/ui-transfer';
import {collectDownload} from '../harness/fixtures/native-export';
import path from 'node:path';
test('download_ui_waits_for_confirmation_then_cleans_up_only_when_requested',async({app})=>{
  const source=await createFileFixture(app.artifactRoot,8*1048576,'export.bin');const peers=await pairUi(app);
  await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  const row=peers.guest.getByTestId('history-row').filter({has:peers.guest.getByRole('heading',{name:'export.bin',exact:true})});
  await expect(row.getByRole('button',{name:'Tải xuống',exact:true})).toBeVisible();
  const artifact=await collectDownload(peers.guest,path.join(app.artifactRoot,'ui-export.bin'),()=>row.getByRole('button',{name:'Tải xuống',exact:true}).click());
  expect(artifact.size).toBe(source.size);expect(artifact.sha256).toBe(source.sha256);await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','export-pending');
  expect((await storedFile(peers.guestContext,app.origin,'export.bin'))?.stage).toBe('export-pending');
  await row.getByRole('button',{name:'Xác nhận đã lưu',exact:true}).click();await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','saved');
  expect((await storedFile(peers.guestContext,app.origin,'export.bin'))?.stage).toBe('saved');
  await row.getByRole('button',{name:'Xác nhận và xóa bản trong trình duyệt',exact:true}).click();await expect(row).toHaveCount(0);
  expect(await storedFile(peers.guestContext,app.origin,'export.bin')).toBeNull();
});
test('native_save_ui_closes_real_sandbox_file_and_retains_source_until_explicit_cleanup',async({app},testInfo)=>{
  app.beforePeerLoad=async page=>{await page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{nativeExportMode:'sandbox'}));};
  const source=await createFileFixture(app.artifactRoot,8*1048576,'native.bin');const peers=await pairUi(app);await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  const row=peers.guest.getByTestId('history-row');await row.getByRole('button',{name:'Lưu file',exact:true}).click();await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','saved');
  const artifact=await collectDownload(peers.guest,path.join(app.artifactRoot,'native-ui.bin'),()=>peers.guest.evaluate(async()=>Reflect.get(window,'__PEERDROP_TEST_EXPORT_COLLECT__')()));
  await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_EXPORT_RELEASE__')());expect(artifact.size).toBe(source.size);expect(artifact.sha256).toBe(source.sha256);expect((await storedFile(peers.guestContext,app.origin,'native.bin'))?.stage).toBe('saved');
  await testInfo.attach('exported-ui',{body:await peers.guest.screenshot({fullPage:true}),contentType:'image/png'});
  await row.getByRole('button',{name:'Xác nhận và xóa bản trong trình duyệt',exact:true}).click();await expect(row).toHaveCount(0);
});
for(const mode of ['cancel','quota','close-fail'] as const)test(`native_${mode}_ui_preserves_verified_source`,async({app})=>{
  app.beforePeerLoad=async page=>{await page.addInitScript(mode=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{nativeExportMode:mode}),mode);};
  const source=await createFileFixture(app.artifactRoot,8193,'retained.bin');const peers=await pairUi(app);await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  await peers.guest.getByTestId('history-row').getByRole('button',{name:'Lưu file',exact:true}).click();
  if(mode==='cancel')await expect(peers.guest.getByText('Đã hủy xuất file; bản trong trình duyệt vẫn được giữ lại.',{exact:true})).toBeVisible();
  else await expect(peers.guest.locator('[data-error-code]')).toHaveAttribute('data-error-code',mode==='quota'?'EXPORT_QUOTA_EXCEEDED':'EXPORT_PERMISSION_DENIED');
  await expect(peers.guest.getByTestId('transfer-stage')).toHaveAttribute('data-stage','verified');expect(await storedFile(peers.guestContext,app.origin,'retained.bin')).toEqual({stage:'verified',size:source.size,hash:source.sha256});
});
