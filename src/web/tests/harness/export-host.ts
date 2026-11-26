import { exportVerifiedFile, confirmSaved } from '../../src/features/storage/export';
import {
  sandboxNativePort,
  downloadSandboxArtifact,
  releaseSandboxArtifact,
  sandboxWritableSupported,
  rememberSandboxDestination,
  type SandboxMode
} from './native-export-port';
import { directoryDestination } from '../../src/features/storage/directory-destination';
import type { OpfsClient } from '../../src/features/storage/opfs-client';
export const exportHost = {
  async exportToDirectory(this: { storage?: OpfsClient }, id: string) {
    const storage = this.storage!,
      record = await storage.get(id);
    if (!record) throw new Error('PARTIAL_NOT_FOUND');
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('batch-export-test', { create: true });
    const existing = await directory.getFileHandle(record.manifest.name, { create: true });
    const original = await existing.createWritable();
    await original.write(new Uint8Array([13, 14, 15]));
    await original.close();
    const destination = directoryDestination(directory);
    const outcome = await exportVerifiedFile(record, storage, new AbortController().signal, {
      ...destination,
      async chooseDestination(name) {
        const chosen = await destination.chooseDestination(name);
        rememberSandboxDestination(chosen);
        return chosen;
      }
    });
    return {
      outcome,
      record: (await storage.get(id)) ?? { stage: 'saved', savedFileName: outcome.savedFileName },
      original: [...new Uint8Array(await (await existing.getFile()).arrayBuffer())]
    };
  },
  async exportRecord(this: { storage?: OpfsClient }, id: string, mode: SandboxMode | 'download') {
    const record = await this.storage!.get(id);
    if (!record) throw new Error('PARTIAL_NOT_FOUND');
    let peak = 0;
    const outcome = await exportVerifiedFile(
      record,
      this.storage!,
      new AbortController().signal,
      mode === 'download' ? null : sandboxNativePort(mode),
      bytes => (peak = Math.max(peak, bytes))
    );
    return {
      outcome,
      record: (await this.storage!.get(id)) ?? { stage: 'saved' },
      maxExportBufferBytes: peak
    };
  },
  confirmExport(this: { storage?: OpfsClient }, id: string, remove: boolean) {
    return confirmSaved(id, remove, this.storage!);
  },
  downloadSandboxArtifact,
  releaseSandboxArtifact,
  sandboxWritableSupported
};
