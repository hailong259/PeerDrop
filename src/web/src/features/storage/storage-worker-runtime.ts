import {DurableStorage} from './storage-engine';
import {IndexedDbJournal} from './journal';
import {browserStorageIo,probeSyncStorage} from './opfs-io';
import {StorageError,type StorageBoundary,type StoragePort,type StorageIo} from './storage-types';
type WorkerScope={onmessage:((event:MessageEvent)=>void)|null;postMessage:(message:unknown)=>void};
export function startStorageWorker(scope:WorkerScope,boundary?:(name:StorageBoundary)=>void|Promise<void>,io:StorageIo=browserStorageIo()){
  const journal=new IndexedDbJournal(),store=new DurableStorage(io,journal,boundary,bufferBytes=>scope.postMessage({type:'storage-buffer',bufferBytes}));let chain=Promise.resolve();
  type StorageOperation=Exclude<keyof StoragePort,'onBuffer'|'interrupt'>;
  const methods=new Set<StorageOperation>(['create','commitBlock','recover','verify','getFile','get','setStage','markSaved','list','close','discard']);
  scope.onmessage=event=>{
    const request=event.data;
    if(!request||!Number.isSafeInteger(request.id)||!Array.isArray(request.args))return;
    chain=chain.then(async()=>{
      try{
        let value:unknown;
        if(request.op==='probe')value=await probeSyncStorage();
        else{
          if(!methods.has(request.op))throw new StorageError('STORAGE_REQUEST_INVALID');
          const method=store[request.op as StorageOperation] as (...args:unknown[])=>Promise<unknown>;
          value=await method.apply(store,request.args);
        }
        scope.postMessage({id:request.id,value});
      }catch(error){
        const code=error instanceof StorageError?error.code:(error as Error).name==='QuotaExceededError'?'STORAGE_QUOTA_EXCEEDED':(error as Error).name==='NotFoundError'?'PARTIAL_FILE_MISSING':'STORAGE_FAILED';
        scope.postMessage({id:request.id,error:code});
      }
    }).catch(()=>{});
  };
}
