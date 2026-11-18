import {test,expect} from '../harness/fixtures/local-app';
import {createFileFixture} from '../harness/fixtures/files';
import {pairUi,chooseAndOffer,expectVerified} from '../harness/fixtures/ui-transfer';
import {collectDownload} from '../harness/fixtures/native-export';
import type {Page} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
async function exportAndCheck(page:Page,artifactRoot:string,source:{size:number;sha256:string}){
  const row=page.getByTestId('history-row');const artifact=await collectDownload(page,path.join(artifactRoot,'mvp-export.bin'),()=>row.getByRole('button',{name:'Tải xuống',exact:true}).click());
  expect(artifact.size).toBe(source.size);expect(artifact.sha256).toBe(source.sha256);await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage','export-pending');
  await row.getByRole('button',{name:'Xác nhận và xóa bản trong trình duyệt',exact:true}).click();await expect(row).toHaveCount(0);await expect(page.getByTestId('transfer-stage')).toHaveAttribute('data-stage','saved');return {size:artifact.size,sha256:artifact.sha256};
}
test('zero_byte_full_ui_workflow_exports_and_diagnostics_are_local_redacted_and_stop_polling',async({app},testInfo)=>{
  app.beforePeerLoad=page=>page.addInitScript(()=>{let count=0;const original=RTCPeerConnection.prototype.getStats;RTCPeerConnection.prototype.getStats=function(...args){count++;return original.apply(this,args);};Reflect.set(window,'__PEERDROP_STATS_READS__',()=>count);});
  const source=await createFileFixture(app.artifactRoot,0,'rỗng.bin');const peers=await pairUi(app);await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  const artifact=await exportAndCheck(peers.guest,app.artifactRoot,source);
  await peers.guest.clock.install();await peers.guest.getByText('Thông tin kết nối',{exact:true}).click();await expect(peers.guest.getByTestId('candidate-types')).toContainText('host');
  const diagnostic=await collectDownload(peers.guest,path.join(app.artifactRoot,'diagnostics.json'),()=>peers.guest.getByRole('button',{name:'Tải diagnostics',exact:true}).click());
  const value=JSON.parse(await fs.readFile(diagnostic.path,'utf8'));expect(value.localCandidateType).toBe('host');expect(value.remoteCandidateType).toBe('host');expect(value.scopeViolation).toBe(false);expect(value.stage).toBe('saved');
  expect(Object.keys(value).sort()).toEqual(['bytesQueued','bytesReceived','connectionDurationMs','connectionState','durableOffset','engineBufferBytes','iceState','localCandidateType','outstandingBytes','protocol','remoteCandidateType','rttSeconds','scopeViolation','stage','stageDurationMs','storageWriteMs','totalBytes'].sort());
  expect(JSON.stringify(value)).not.toContain('rỗng.bin');
  await peers.guest.getByText('Thông tin kết nối',{exact:true}).click();const reads=await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_STATS_READS__')());await peers.guest.clock.fastForward(3500);expect(await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_STATS_READS__')())).toBe(reads);
  await testInfo.attach('mvp-zero-byte-export',{body:JSON.stringify(artifact),contentType:'application/json'});
});
test('interrupt_reopen_repair_resume_then_export_independent_artifact',async({app},testInfo)=>{
  test.setTimeout(90000);app.beforePeerLoad=page=>page.addInitScript(()=>Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{stallStorage:true,stallAfterBytes:1048576}));
  const source=await createFileFixture(app.artifactRoot,8*1048576,'khôi phục.bin');let peers=await pairUi(app);await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable','1048576');
  app.beforePeerLoad=undefined;peers=await app.reopenPeers(peers);await pairUi(app,peers);await peers.guest.getByTestId('history-row').getByRole('button',{name:'Tiếp tục file',exact:true}).click();await expect(peers.owner.getByTestId('resume-source-request')).toBeVisible();await peers.owner.getByLabel('Chọn file').setInputFiles(source.path);await peers.owner.getByRole('button',{name:'Kiểm tra nguồn và tiếp tục',exact:true}).click();await Promise.all([peers.owner,peers.guest].map(expectVerified));
  const artifact=await exportAndCheck(peers.guest,app.artifactRoot,source);await peers.guest.reload();await expect(peers.guest.getByRole('heading',{name:'File trong trình duyệt',exact:true})).toBeVisible();await expect(peers.guest.getByTestId('history-row')).toHaveCount(0);
  await testInfo.attach('mvp-resume-export',{body:JSON.stringify({...artifact,relaunched:true,newPair:true,safePrefix:1048576}),contentType:'application/json'});
});
test('backend_stopped_current_file_finishes_and_exports_without_signaling',async({app},testInfo)=>{
  test.setTimeout(75000);app.beforePeerLoad=page=>page.addInitScript(()=>{
    Reflect.set(window,'__PEERDROP_TEST_FAULTS__',{stallStorage:true,stallAfterBytes:1048576});
    const events:unknown[]=[];Reflect.set(window,'__PEERDROP_TEST_BOUNDARY_LOG__',events);const record=(entry:unknown)=>{events.push({at:performance.now(),entry});if(events.length>100)events.shift();};
    const send=RTCDataChannel.prototype.send;RTCDataChannel.prototype.send=function(value){if(typeof value==='string'){try{const data=JSON.parse(value);if(['ERROR','BLOCK_BEGIN','BLOCK_END','CHECKPOINT_ACK','FILE_END','FILE_VERIFIED'].includes(data.type))record({boundary:'control-send',type:data.type,code:data.code,index:data.index,durableOffset:data.durableOffset});}catch{}}return Reflect.apply(send,this,[value]);};
    const observed=new WeakSet<Worker>(),post=Worker.prototype.postMessage;Worker.prototype.postMessage=function(value,...options){if(!observed.has(this)){observed.add(this);this.addEventListener('message',event=>{if(event.data?.error||event.data?.testBoundary)record({boundary:'worker-reply',id:event.data.id,error:event.data.error,phase:event.data.testBoundary});});this.addEventListener('error',event=>record({boundary:'worker-error',message:event.message}));}if(value?.op)record({boundary:'worker-request',id:value.id,op:value.op,index:value.op==='commitBlock'?value.args[1]:undefined});return Reflect.apply(post,this,[value,...options]);};
  });
  const source=await createFileFixture(app.artifactRoot,8*1048576,'offline.bin');const peers=await pairUi(app);
  try{
    await chooseAndOffer(peers.owner,source.path);await peers.guest.getByRole('button',{name:'Nhận file',exact:true}).click();await expect(peers.guest.getByTestId('transfer-counters')).toHaveAttribute('data-durable','1048576');
    await app.backend.stop();for(const page of [peers.owner,peers.guest])await expect(page.getByTestId('control-status')).not.toHaveAttribute('data-state','connected');await peers.guest.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_STORAGE_RELEASE__')());await Promise.all([peers.owner,peers.guest].map(expectVerified));
    const artifact=await exportAndCheck(peers.guest,app.artifactRoot,source);await expect(peers.owner.getByRole('button',{name:'Gửi file',exact:true})).toBeDisabled();await testInfo.attach('mvp-offline-export',{body:JSON.stringify({...artifact,backendStopped:true}),contentType:'application/json'});
  }finally{for(const [name,page] of [['owner',peers.owner],['guest',peers.guest]] as const)await testInfo.attach('outage-boundaries-'+name,{body:JSON.stringify(await page.evaluate(()=>Reflect.get(window,'__PEERDROP_TEST_BOUNDARY_LOG__'))),contentType:'application/json'});}
});
