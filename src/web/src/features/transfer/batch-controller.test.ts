import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createBatchController,type BatchDependencies} from './batch-controller';
import {BATCH_CONSENT_MS,type BatchMessage} from './batch-types';
import type {TransferProgress} from './protocol-types';
import type {TransferRecord} from '../storage/storage-types';

afterEach(()=>vi.useRealTimers());
const epoch=randomUUID();
const sessionId=randomUUID(),owner=randomUUID(),guest=randomUUID();
const folder={kind:'directory'} as FileSystemDirectoryHandle;
const file=()=>new File([new Uint8Array([1,2,3])],'Ảnh.bin');

function fixture(ownerSide=false) {
  const send=vi.fn<(message:BatchMessage)=>void>();
  const identity={sessionId,localActorId:ownerSide?owner:guest,remoteActorId:ownerSide?guest:owner,role:ownerSide?'owner' as const:'guest' as const};
  const chooseDirectory=vi.fn<()=>Promise<FileSystemDirectoryHandle|null>>(async()=>folder);
  const deps:BatchDependencies={epoch,identity,send,chooseDirectory,canAuthorize:()=>true,canChooseDirectory:()=>true,
    waitForProtocol:async()=>{},maxMessageBytes:()=>16_384,id:randomUUID,
    authorizeBatchOffer:async batchId=>({...permit(batchId,false)})};
  const controller=createBatchController(deps);
  function permit(batchId:string,incoming=true){
    return {permitId:randomUUID(),batchId,sessionId,senderId:incoming?identity.remoteActorId:identity.localActorId,
      receiverId:incoming?identity.localActorId:identity.remoteActorId,expiresAt:new Date(Date.now()+10000).toISOString()};
  }
  function offer() {
    const batchId=randomUUID(),allowed=permit(batchId);
    controller.onPermit(allowed);
    controller.onControl({type:'BATCH_OFFER',epoch,batchId,permitId:allowed.permitId,
      entries:[{transferId:randomUUID(),name:'Ảnh.bin',size:3}]});
    return batchId;
  }
  return {controller,chooseDirectory,send,offer,permit,deps};
}

it('content_credit_is_zero_until_directory_accept',async()=>{
  const f=fixture();const id=f.offer();
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');
  expect(f.send).not.toHaveBeenCalled();
  expect(f.controller.allowsFile({transferId:f.controller.snapshot!.entries[0].transferId,name:'Ảnh.bin',size:3})).toBe(false);
  await f.controller.accept();
  expect(f.chooseDirectory).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledWith({type:'BATCH_ACCEPT',epoch,batchId:id});
  expect(f.controller.snapshot?.stage).toBe('transferring');
  f.controller.dispose();
});

it.each(['timeout','cancel','epoch'])('late_picker_after_%s_is_ignored',async(invalidated)=>{
  vi.useFakeTimers();
  const f=fixture();const id=f.offer();
  let selected!:(value:FileSystemDirectoryHandle)=>void;
  f.chooseDirectory.mockImplementationOnce(()=>new Promise(resolve=>{selected=resolve;}));
  const accepting=f.controller.accept();
  if(invalidated==='timeout')vi.advanceTimersByTime(BATCH_CONSENT_MS);
  else if(invalidated==='cancel')f.controller.onControl({type:'BATCH_CANCEL',epoch,batchId:id});
  else f.controller.dispose();
  selected(folder);
  await accepting;
  expect(f.controller.snapshot?.stage).toBe(invalidated==='timeout'?'rejected':invalidated==='cancel'?'cancelled':'choosing-directory');
  expect(f.send).not.toHaveBeenCalledWith({type:'BATCH_ACCEPT',epoch,batchId:id});
  f.controller.dispose();
});

it('both_sides_offer_owner_wins',async()=>{
  const f=fixture();
  await f.controller.offer([file()]);
  const local=f.controller.snapshot!.batchId;
  const remote=f.offer();
  expect(f.controller.snapshot?.batchId).toBe(remote);
  expect(f.send).toHaveBeenCalledWith({type:'BATCH_CANCEL',epoch,batchId:local});
  f.controller.dispose();
});

it('picker_cancel_leaves_offer_pending',async()=>{
  const f=fixture();f.offer();
  f.chooseDirectory.mockResolvedValueOnce(null);
  await f.controller.accept();
  expect(f.controller.snapshot?.stage).toBe('awaiting-consent');
  expect(f.send).not.toHaveBeenCalled();
  f.controller.reject();
  expect(f.controller.snapshot?.stage).toBe('rejected');
  f.controller.dispose();
});

it('a_cancelled_offer_cannot_be_restored_by_a_delayed_permit',()=>{
  const f=fixture(),batchId=randomUUID(),permit=f.permit(batchId);
  const offer={type:'BATCH_OFFER' as const,epoch,batchId,permitId:permit.permitId,
    entries:[{transferId:randomUUID(),name:'late.bin',size:3}]};
  f.controller.onControl(offer);
  f.controller.onControl({type:'BATCH_CANCEL',epoch,batchId});
  f.controller.onPermit(permit);
  expect(f.controller.snapshot).toBeNull();
  f.controller.dispose();
});

it('sender_rejects_late_acceptance_before_the_delayed_timer_runs',async()=>{
  const f=fixture();
  let now=Date.now();
  f.deps.now=()=>now;
  const controller=createBatchController(f.deps),start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await controller.offer([file()]);
  now+=BATCH_CONSENT_MS;
  controller.onControl({type:'BATCH_ACCEPT',epoch,batchId:controller.snapshot!.batchId});
  expect(start).not.toHaveBeenCalled();
  expect(controller.snapshot).toMatchObject({stage:'rejected',reason:'BATCH_EXPIRED'});
  controller.dispose();
});

it('unsupported_picker_never_accepts',async()=>{
  const f=fixture();f.deps.canChooseDirectory=()=>false;f.offer();
  await expect(f.controller.accept()).rejects.toThrow('DIRECTORY_PICKER_UNSUPPORTED');
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
  f.controller.dispose();
});

const progress=(id:string,stage:TransferProgress['stage']):TransferProgress=>({
  transferId:id,stage,bytesQueued:3,bytesReceived:3,durableOffset:3,totalBytes:3,
  bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
});
it('a_lost_saved_notification_keeps_the_committed_local_result',async()=>{
  const f=fixture(),batchId=randomUUID(),permit=f.permit(batchId),transferId=randomUUID();
  const save=vi.fn(async()=> 'first.bin');
  f.deps.file={start:async()=>{},cancel:async()=>{},save,requestResume:async()=>{}};
  f.controller.onPermit(permit);
  f.controller.onControl({type:'BATCH_OFFER',epoch,batchId,permitId:permit.permitId,
    entries:[{transferId,name:'first.bin',size:3},{transferId:randomUUID(),name:'second.bin',size:3}]});
  await f.controller.accept();
  f.send.mockImplementation(message=>{if(message.type==='BATCH_FILE_SAVED')throw new Error('CHANNEL_CLOSED');});
  f.controller.onFileProgress(progress(transferId,'verified'));
  await vi.waitFor(()=>expect(f.controller.snapshot).toMatchObject({stage:'stopped',currentIndex:1,
    entries:[{stage:'saved',savedFileName:'first.bin'},{stage:'queued'}]}));
  await f.controller.retrySave();
  expect(save).toHaveBeenCalledOnce();
  f.controller.dispose();
});
it('resumed_record_requires_directory_before_receiving',async()=>{
  const f=fixture();
  const requestResume=vi.fn(async()=>{});
  f.deps.file={start:async()=>{},cancel:async()=>{},save:async()=>'',requestResume};
  const record={manifest:{transferId:randomUUID()}} as TransferRecord;
  f.chooseDirectory.mockResolvedValueOnce(null);
  await f.controller.resumeRecord(record);
  expect(requestResume).not.toHaveBeenCalled();
  await f.controller.resumeRecord(record);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  f.controller.dispose();
});

it('second_file_stays_queued_until_matching_saved_message',async()=>{
  const f=fixture();
  const start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await f.controller.offer([file(),file(),new File([],'empty')]);
  const {batchId,entries}=f.controller.snapshot!;
  f.controller.onControl({type:'BATCH_ACCEPT',epoch,batchId});
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(File),entries[0].transferId);
  f.controller.onFileProgress(progress(entries[0].transferId,'verified'));
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId,index:1,transferId:entries[1].transferId});
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch:randomUUID(),batchId,index:0,transferId:entries[0].transferId});
  expect(start).toHaveBeenCalledTimes(1);
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId,index:0,transferId:entries[0].transferId});
  expect(start).toHaveBeenCalledTimes(2);
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId,index:0,transferId:entries[0].transferId});
  expect(start).toHaveBeenCalledTimes(2);
  f.controller.dispose();
});

it.each([false,true])('control_loss_requires_explicit_resume even if signaling already recovered=%s',async(recoverEarly)=>{
  const f=fixture();
  let online=true;
  f.deps.canAuthorize=()=>online;
  const start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await f.controller.offer([file(),file()]);
  const {batchId,entries}=f.controller.snapshot!;
  f.controller.onControl({type:'BATCH_ACCEPT',epoch,batchId});
  f.controller.onFileProgress(progress(entries[0].transferId,'transferring'));
  online=false;
  f.controller.handleAuthorityChange();
  if(recoverEarly){
    online=true;
    f.controller.handleAuthorityChange();
  }
  f.controller.onFileProgress(progress(entries[0].transferId,'verified'));
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId,index:0,transferId:entries[0].transferId});
  expect(start).toHaveBeenCalledTimes(1);
  expect(f.controller.snapshot).toMatchObject({stage:'stopped',currentIndex:1,reason:'CONTROL_UNAVAILABLE'});
  online=true;
  f.controller.handleAuthorityChange();
  expect(start).toHaveBeenCalledTimes(1);
  await f.controller.resumeQueue();
  expect(start).toHaveBeenCalledTimes(2);
  f.controller.dispose();
});

it('sender_resumes_at_next_incomplete_file_upon_BATCH_RESUME',async()=>{
  const f=fixture();
  const start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await f.controller.offer([file(),file(),file()]);
  const {batchId,entries}=f.controller.snapshot!;
  f.controller.onControl({type:'BATCH_RESUME',epoch,batchId,completedIndices:[0]});
  expect(f.controller.snapshot?.entries[0].stage).toBe('saved');
  expect(f.controller.snapshot?.currentIndex).toBe(1);
  expect(start).toHaveBeenCalledWith(expect.any(File),entries[1].transferId);
  f.controller.dispose();
});

it('getFile_returns_file_by_transfer_id_for_sender',async()=>{
  const f=fixture(true);
  const file1=new File([new Uint8Array([1,2,3])],'doc1.txt');
  const file2=new File([new Uint8Array([4,5,6])],'photo2.png');
  await f.controller.offer([file1,file2]);
  const entries=f.controller.snapshot!.entries;
  expect(f.controller.getFile(entries[0].transferId)).toBe(file1);
  expect(f.controller.getFile(entries[1].transferId)).toBe(file2);
  expect(f.controller.getFile('unknown')).toBeUndefined();

  // Complete batch to stage 'done'
  f.controller.onControl({type:'BATCH_ACCEPT',epoch,batchId:f.controller.snapshot!.batchId});
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId:f.controller.snapshot!.batchId,index:0,transferId:entries[0].transferId});
  f.controller.onFileProgress({transferId:entries[0].transferId,bytesQueued:3,bytesReceived:3,durableOffset:3,totalBytes:3,stage:'verified',bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()});
  f.controller.onControl({type:'BATCH_FILE_SAVED',epoch,batchId:f.controller.snapshot!.batchId,index:1,transferId:entries[1].transferId});
  f.controller.onFileProgress({transferId:entries[1].transferId,bytesQueued:3,bytesReceived:3,durableOffset:3,totalBytes:3,stage:'verified',bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()});
  expect(f.controller.snapshot?.stage).toBe('done');
  expect(f.controller.getFile(entries[0].transferId)).toBe(file1);
  expect(f.controller.getFile(entries[1].transferId)).toBe(file2);

  f.controller.dispose();
});

it('resumeRecord_supports_mobile_fallback_without_directory_picker',async()=>{
  const f=fixture();
  f.deps.canChooseDirectory=()=>false;
  f.deps.allowMobileFallback=true;
  const requestResume=vi.fn(async()=>{});
  const save=vi.fn(async()=> 'mobile-resume.bin');
  const onResumeSaved=vi.fn();
  f.deps.onResumeSaved=onResumeSaved;
  f.deps.file={start:async()=>{},cancel:async()=>{},save,requestResume};
  const transferId=randomUUID();
  const record={
    schemaVersion:1,
    manifest:{protocolVersion:2,transferId,size:1024,fastFingerprint:'a'.repeat(64),integrityBlockSize:1048576,name:'mobile-resume.bin',mimeType:'',lastModified:1},
    checkpoint:{durableOffset:512,nextBlockIndex:1},
    stage:'paused',
    updatedAt:Date.now(),
    locator:`${transferId}.partial`
  } as TransferRecord;

  await f.controller.resumeRecord(record);
  expect(f.chooseDirectory).not.toHaveBeenCalled();
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);

  f.controller.onFileProgress(progress(transferId,'verified'));
  await vi.waitFor(()=>expect(save).toHaveBeenCalledWith(transferId,undefined,expect.any(AbortSignal)));
  await vi.waitFor(()=>expect(onResumeSaved).toHaveBeenCalledWith(transferId));
  f.controller.dispose();
});

it('resumeRecord_rejects_when_mobile_fallback_disabled_and_no_picker',async()=>{
  const f=fixture();
  f.deps.canChooseDirectory=()=>false;
  f.deps.allowMobileFallback=false;
  f.deps.file={start:async()=>{},cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  const record={manifest:{transferId:randomUUID()}} as TransferRecord;
  await expect(f.controller.resumeRecord(record)).rejects.toThrow('DIRECTORY_PICKER_UNSUPPORTED');
  f.controller.dispose();
});

it('resumeQueue_sends_BATCH_CONTINUE_even_when_current_file_has_durableOffset',async()=>{
  const f=fixture(true);
  const start=vi.fn(async()=>{});
  f.deps.file={start,cancel:async()=>{},save:async()=>'',requestResume:async()=>{}};
  await f.controller.offer([file(),file()]);
  const {batchId,entries}=f.controller.snapshot!;
  f.controller.onControl({type:'BATCH_ACCEPT',epoch,batchId});
  f.controller.onFileProgress({
    transferId:entries[0].transferId,stage:'failed',bytesQueued:512,bytesReceived:512,
    durableOffset:512,totalBytes:1024,bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
  });
  expect(f.controller.snapshot?.stage).toBe('stopped');
  await f.controller.resumeQueue();
  expect(f.send).toHaveBeenCalledWith({type:'BATCH_CONTINUE',epoch,batchId,index:0});
  expect(f.controller.snapshot?.stage).toBe('transferring');
  expect(start).toHaveBeenCalledTimes(1);
  f.controller.dispose();
});

it('receiver_BATCH_CONTINUE_invokes_onContinueInterrupted_when_current_item_has_durableOffset',async()=>{
  const f=fixture();
  const onContinueInterrupted=vi.fn();
  f.deps.onContinueInterrupted=onContinueInterrupted;
  const controller=createBatchController(f.deps);
  const batchId=randomUUID(),allowed=f.permit(batchId),transferId=randomUUID();
  controller.onPermit(allowed);
  controller.onControl({type:'BATCH_OFFER',epoch,batchId,permitId:allowed.permitId,entries:[{transferId,name:'a.bin',size:1024}]});
  await controller.accept();
  controller.onFileProgress({
    transferId,stage:'failed',bytesQueued:512,bytesReceived:512,durableOffset:512,totalBytes:1024,
    bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');
  controller.onControl({type:'BATCH_CONTINUE',epoch,batchId,index:0});
  expect(onContinueInterrupted).toHaveBeenCalledWith(transferId);
  expect(controller.snapshot?.stage).toBe('transferring');
  controller.dispose();
});

it('resumeRecord_reuses_batch_directory_after_BATCH_CONTINUE_without_calling_chooseDirectory',async()=>{
  const f=fixture();
  const onContinueInterrupted=vi.fn();
  const requestResume=vi.fn(async()=>{});
  const queryPermission=vi.fn(async()=>'granted' as PermissionState);
  const dirWithPerm={kind:'directory',name:'Downloads',queryPermission} as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(dirWithPerm);
  f.deps.onContinueInterrupted=onContinueInterrupted;
  f.deps.file={start:async()=>{},cancel:async()=>{},save:async()=>'',requestResume};
  const controller=createBatchController(f.deps);
  const batchId=randomUUID(),allowed=f.permit(batchId),transferId=randomUUID();
  controller.onPermit(allowed);
  controller.onControl({type:'BATCH_OFFER',epoch,batchId,permitId:allowed.permitId,entries:[{transferId,name:'a.bin',size:1024}]});
  await controller.accept();
  expect(f.chooseDirectory).toHaveBeenCalledTimes(1);

  controller.onFileProgress({
    transferId,stage:'failed',bytesQueued:512,bytesReceived:512,durableOffset:512,totalBytes:1024,
    bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
  });
  expect(controller.snapshot?.stage).toBe('stopped');

  controller.onControl({type:'BATCH_CONTINUE',epoch,batchId,index:0});
  expect(onContinueInterrupted).toHaveBeenCalledExactlyOnceWith(transferId);
  expect(controller.snapshot?.stage).toBe('transferring');

  const record={
    schemaVersion:1,
    manifest:{protocolVersion:2,transferId,size:1024,fastFingerprint:'a'.repeat(64),integrityBlockSize:1048576,name:'a.bin',mimeType:'',lastModified:1},
    checkpoint:{durableOffset:512,nextBlockIndex:1},
    stage:'paused',
    updatedAt:Date.now(),
    locator:`${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(queryPermission).toHaveBeenCalledWith({mode:'readwrite'});
  expect(f.chooseDirectory).toHaveBeenCalledTimes(1);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  expect(controller.currentDirectory).toBe(dirWithPerm);
  controller.dispose();
});

it('resumeRecord_falls_back_to_chooseDirectory_when_batch_directory_permission_revoked',async()=>{
  const f=fixture();
  const requestResume=vi.fn(async()=>{});
  const queryPermission=vi.fn(async()=>'prompt' as PermissionState);
  const staleDir={kind:'directory',name:'OldDownloads',queryPermission} as unknown as FileSystemDirectoryHandle;
  const freshDir={kind:'directory',name:'NewDownloads'} as unknown as FileSystemDirectoryHandle;
  f.chooseDirectory.mockResolvedValueOnce(staleDir).mockResolvedValueOnce(freshDir);
  f.deps.file={start:async()=>{},cancel:async()=>{},save:async()=>'',requestResume};
  const controller=createBatchController(f.deps);
  const batchId=randomUUID(),allowed=f.permit(batchId),transferId=randomUUID();
  controller.onPermit(allowed);
  controller.onControl({type:'BATCH_OFFER',epoch,batchId,permitId:allowed.permitId,entries:[{transferId,name:'a.bin',size:1024}]});
  await controller.accept();

  controller.onFileProgress({
    transferId,stage:'failed',bytesQueued:512,bytesReceived:512,durableOffset:512,totalBytes:1024,
    bytesPerSecond:null,etaSeconds:null,updatedAt:Date.now()
  });
  controller.onControl({type:'BATCH_CONTINUE',epoch,batchId,index:0});

  const record={
    schemaVersion:1,
    manifest:{protocolVersion:2,transferId,size:1024,fastFingerprint:'a'.repeat(64),integrityBlockSize:1048576,name:'a.bin',mimeType:'',lastModified:1},
    checkpoint:{durableOffset:512,nextBlockIndex:1},
    stage:'paused',
    updatedAt:Date.now(),
    locator:`${transferId}.partial`
  } as TransferRecord;

  await controller.resumeRecord(record);
  expect(queryPermission).toHaveBeenCalledWith({mode:'readwrite'});
  expect(f.chooseDirectory).toHaveBeenCalledTimes(2);
  expect(requestResume).toHaveBeenCalledExactlyOnceWith(record);
  expect(controller.currentDirectory).toBe(freshDir);
  controller.dispose();
});

