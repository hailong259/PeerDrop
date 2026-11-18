import {hashBlobInChunks} from './hash-core';
self.onmessage=async(event:MessageEvent<{file:Blob}>)=>{
  try{
    const hash=await hashBlobInChunks(event.data.file,new AbortController().signal,bytes=>self.postMessage({bytes}),bufferBytes=>self.postMessage({bufferBytes}));
    self.postMessage({hash});
  }catch{self.postMessage({error:'SOURCE_READ_FAILED'});}
};
