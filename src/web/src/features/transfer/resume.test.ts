import {afterEach,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {validateResumeSource,validateResumeCheckpoint} from './resume';
import {hashBlobInChunks} from './hash-core';
import type {TransferRecord} from '../storage/storage-types';
import {fixture,file,cleanupTransfers,sessionId,epoch} from '../../../tests/unit/transfer-fixture';
afterEach(()=>{cleanupTransfers();vi.clearAllTimers();vi.useRealTimers();});
const id='550e8400-e29b-41d4-a716-446655440000';
const bytes=new Uint8Array(1048576+17).fill(31);
const record:TransferRecord={schemaVersion:1,manifest:{protocolVersion:1,transferId:id,size:bytes.length,fullFileSha256:createHash('sha256').update(bytes).digest('hex'),integrityBlockSize:1048576,name:'original.bin',mimeType:'',lastModified:1},checkpoint:{durableOffset:1048576,nextBlockIndex:1},stage:'paused',updatedAt:0,locator:id+'.partial'};
it('same_name_and_size_but_different_source_is_rejected',async()=>{
  const changed=new File([new Uint8Array(bytes.length).fill(47)],record.manifest.name,{lastModified:1});
  await expect(validateResumeSource(changed,record,new AbortController().signal,()=>{},hashBlobInChunks)).rejects.toMatchObject({code:'SOURCE_MISMATCH'});
});
it('matching_full_source_hash_accepts_changed_display_metadata',async()=>{
  const file=new File([bytes],'renamed.bin',{lastModified:999});await expect(validateResumeSource(file,record,new AbortController().signal,()=>{},hashBlobInChunks)).resolves.toBeUndefined();
});
it('size_mismatch_is_rejected_before_reading_source',async()=>{
  const hash=vi.fn();await expect(validateResumeSource(new File(['x'],'original.bin'),record,new AbortController().signal,()=>{},hash)).rejects.toMatchObject({code:'SOURCE_MISMATCH'});expect(hash).not.toHaveBeenCalled();
});
it('resume_rejects_unaligned_unsafe_or_inconsistent_checkpoint',()=>{
  expect(()=>validateResumeCheckpoint(record)).not.toThrow();
  for(const checkpoint of [{durableOffset:3,nextBlockIndex:1},{durableOffset:Number.MAX_SAFE_INTEGER+1,nextBlockIndex:1},{durableOffset:1048576,nextBlockIndex:2}])expect(()=>validateResumeCheckpoint({...record,checkpoint})).toThrow('CHECKPOINT_INVALID');
});
it('resumes_only_reverified_contiguous_prefix',async()=>{
  const f=fixture();f.target.seed(record,bytes.slice(0,1048576));await f.receiver.requestResume(record);
  await vi.waitFor(()=>expect(f.resumeOffers).toHaveLength(1));await f.sender.resume(new File([bytes],'renamed.bin',{lastModified:99}),f.resumeOffers[0]);
  await vi.waitFor(()=>expect(f.sender.progress?.stage).toBe('verified'));
  expect(f.target.record!.checkpoint.durableOffset).toBe(bytes.length);expect(f.sender.metrics.binaryFramesSent).toBe(1);
});
it('recovery_resets_uncommitted_progress',async()=>{
  const f=fixture();f.target.seed(record,bytes.slice(0,1048576));
  const stale={...record,checkpoint:{durableOffset:bytes.length,nextBlockIndex:2}};await f.receiver.requestResume(stale);
  expect(f.receiver.progress?.durableOffset).toBe(1048576);expect(f.receiver.progress?.bytesReceived).toBe(1048576);expect(f.receiver.progress?.bytesQueued).toBe(1048576);
});
it('new_epoch_discards_old_acks_during_resume',async()=>{
  const nextEpoch='660e8400-e29b-41d4-a716-446655440005';const f=fixture({epoch:nextEpoch});f.target.seed(record,bytes.slice(0,1048576));await f.receiver.requestResume(record);
  await vi.waitFor(()=>expect(f.resumeOffers).toHaveLength(1));f.b.send(JSON.stringify({type:'CHECKPOINT_ACK',epoch,transferId:id,durableOffset:bytes.length,creditBytes:4194304}));
  await Promise.resolve();expect(f.sender.progress?.durableOffset).toBe(1048576);
  await f.sender.resume(new File([bytes],'original.bin'),f.resumeOffers[0]);await vi.waitFor(()=>expect(f.sender.progress?.stage).toBe('verified'));
});
it('session_expired_does_not_close_approved_live_file',async()=>{
  const f=fixture();let release!:()=>void;f.target.hold(new Promise<void>(resolve=>release=resolve));await f.sender.offer(file(8*1048576));await vi.waitFor(()=>expect(f.sender.metrics.maxOutstandingBytes).toBe(4194304));
  f.sender.handleControlEvent({type:'session-expired',sessionId});f.receiver.handleControlEvent({type:'credential-invalidated',sessionId});expect(f.a.readyState).toBe('open');expect(f.b.readyState).toBe('open');release();
  await vi.waitFor(()=>expect(f.sender.progress?.stage).toBe('verified'));
  await expect(f.sender.offer(file(0))).rejects.toThrow('CONTROL_UNAVAILABLE');expect(f.authorizations).toBe(1);
});
it('local_cancel_closes_channel_even_when_api_is_down',async()=>{
  const f=fixture({autoAccept:false});await f.sender.offer(file(1048576));f.goOffline();await f.sender.cancel(true);expect(f.a.readyState).toBe('closed');expect(f.sender.progress?.stage).toBe('cancelled');
});
it('explicit_user_close_cancels_current_file_but_unrelated_session_does_not',async()=>{
  const f=fixture({autoAccept:false});await f.sender.offer(file(1048576));f.sender.handleControlEvent({type:'user-closed',sessionId:id});expect(f.a.readyState).toBe('open');
  f.sender.handleControlEvent({type:'user-closed',sessionId});expect(f.a.readyState).toBe('closed');expect(f.sender.progress?.stage).toBe('cancelled');
});
it.each([true,false])('cancel_during_storage_creation_releases_lease_and_honors_keep_%s',async keep=>{
  const f=fixture();let release!:()=>void,entered=false,completed=false;const gate=new Promise<void>(resolve=>release=resolve),create=f.target.api.create;const close=vi.fn(f.target.api.close);f.target.api.close=close;
  f.target.api.create=async manifest=>{entered=true;await gate;const record=await create(manifest);completed=true;return record;};await f.sender.offer(file(1048576));await vi.waitFor(()=>expect(entered).toBe(true));
  await f.receiver.cancel(keep);expect(f.b.readyState).toBe('closed');release();
  await vi.waitFor(()=>expect(completed).toBe(true));
  await vi.waitFor(()=>{if(keep){expect(close).toHaveBeenCalled();expect(f.target.record?.stage).toBe('cancelled');}else expect(f.target.record).toBeNull();});
});
it('cancel_during_recovery_releases_late_lease_and_discards_when_requested',async()=>{
  const f=fixture();f.target.seed(record,bytes.slice(0,1048576));let release!:()=>void,entered=false;const gate=new Promise<void>(resolve=>release=resolve),recover=f.target.api.recover;
  f.target.api.recover=async id=>{entered=true;await gate;return recover(id);};const pending=f.receiver.requestResume(record).catch(error=>(error as Error).message);await vi.waitFor(()=>expect(entered).toBe(true));
  await f.receiver.cancel(false);release();await pending;expect(f.target.record).toBeNull();
});
it('closing_session_after_verification_retains_verified_partial',async()=>{
  const f=fixture();await f.sender.offer(file(1048576));await vi.waitFor(()=>expect(f.sender.progress?.stage).toBe('verified'));
  f.receiver.handleControlEvent({type:'user-closed',sessionId});await Promise.resolve();expect(f.b.readyState).toBe('closed');expect(f.target.record?.stage).toBe('verified');expect(f.receiver.progress?.stage).toBe('verified');
});
