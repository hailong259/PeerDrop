import {exportVerifiedFile,confirmSaved} from '../../src/features/storage/export';
import {sandboxNativePort,downloadSandboxArtifact,releaseSandboxArtifact,sandboxWritableSupported,type SandboxMode} from './native-export-port';
import type {OpfsClient} from '../../src/features/storage/opfs-client';
export const exportHost={
  async exportRecord(this:{storage?:OpfsClient},id:string,mode:SandboxMode|'download'){
    const record=await this.storage!.get(id);if(!record)throw new Error('PARTIAL_NOT_FOUND');let peak=0;
    const outcome=await exportVerifiedFile(record,this.storage!,new AbortController().signal,mode==='download'?null:sandboxNativePort(mode),bytes=>peak=Math.max(peak,bytes));
    return {outcome,record:await this.storage!.get(id),maxExportBufferBytes:peak};
  },
  confirmExport(this:{storage?:OpfsClient},id:string,remove:boolean){return confirmSaved(id,remove,this.storage!);},
  downloadSandboxArtifact,releaseSandboxArtifact,sandboxWritableSupported
};
