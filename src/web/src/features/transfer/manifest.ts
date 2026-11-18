import type {FileManifest} from './protocol-types';
import {BLOCK_BYTES,byteString,exactKeys,isObject,isSha256,isUint,isUuid,requireProtocol} from './protocol-validation';
import {hashSource} from './hashing';
export function validateManifest(value:unknown):FileManifest{
  requireProtocol(isObject(value));
  exactKeys(value,['protocolVersion','transferId','size','fullFileSha256','integrityBlockSize','name','mimeType','lastModified']);
  requireProtocol(value.protocolVersion===1&&value.integrityBlockSize===BLOCK_BYTES&&isUuid(value.transferId)&&isUint(value.size)&&Math.ceil(value.size/BLOCK_BYTES)<=0x100000000&&isSha256(value.fullFileSha256)&&byteString(value.name,1024)&&byteString(value.mimeType,256)&&isUint(value.lastModified));
  return value as unknown as FileManifest;
}
export async function prepareManifest(file:File,signal:AbortSignal,onProgress:(bytes:number)=>void,onHashBuffer?:(bytes:number)=>void):Promise<FileManifest>{
  // Validate display metadata and representable offsets before the O(N) read.
  const base=validateManifest({protocolVersion:1,transferId:crypto.randomUUID(),size:file.size,fullFileSha256:'0'.repeat(64),integrityBlockSize:BLOCK_BYTES,name:file.name,mimeType:file.type,lastModified:file.lastModified});
  return {...base,fullFileSha256:await hashSource(file,signal,onProgress,onHashBuffer)};
}
