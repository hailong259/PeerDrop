import { OpfsClient } from '../../src/features/storage/opfs-client';
import {
  detectStorageCapabilities,
  requireStorageCapabilities
} from '../../src/features/storage/capabilities';
import { prepareManifest } from '../../src/features/transfer/manifest';
import { hashSource } from '../../src/features/transfer/hashing';
import { blockSha256 } from '../../src/features/storage/recovery';
import { IndexedDbJournal } from '../../src/features/storage/journal';
import type { StorageBoundary } from '../../src/features/storage/storage-types';
const source = (id: string) => {
  const file = (document.getElementById(id) as HTMLInputElement).files?.[0];
  if (!file) throw new Error(`No file selected in input #${id}`);
  return file;
};
async function commitInput(client: OpfsClient, file: File, id: string, index: number) {
  const bytes = new Uint8Array(
    await file.slice(index * 1048576, Math.min(file.size, (index + 1) * 1048576)).arrayBuffer()
  );
  return client.commitBlock(id, index, bytes, blockSha256(bytes));
}
export const storageHost = {
  storage: undefined as OpfsClient | undefined,
  async initStorage() {
    const capabilities = await detectStorageCapabilities();
    requireStorageCapabilities(capabilities);
    this.storage ??= new OpfsClient();
    return capabilities;
  },
  async stageInput(input: string, blocks = Infinity) {
    if (!this.storage) await this.initStorage();
    const file = source(input),
      manifest = await prepareManifest(file, new AbortController().signal, () => {});
    await this.storage!.create(manifest);
    for (let index = 0; index < Math.min(blocks, Math.ceil(file.size / 1048576)); index++)
      await commitInput(this.storage!, file, manifest.transferId, index);
    return (await this.storage!.get(manifest.transferId))!;
  },
  async storageSnapshot(id: string) {
    const file = await this.storage!.getFile(id);
    return {
      size: file.size,
      hash: await hashSource(file, new AbortController().signal, () => {})
    };
  },
  async blockRecord(id: string, index: number) {
    return new IndexedDbJournal().block(id, index);
  },
  async mutatePartial(id: string, mode: 'short' | 'corrupt') {
    const worker = new Worker(new URL('./storage-mutation-worker.ts', import.meta.url), {
      type: 'module'
    });
    try {
      await new Promise<void>((resolve, reject) => {
        worker.onmessage = e => (e.data.ok ? resolve() : reject(new Error(e.data.error)));
        worker.onerror = reject;
        worker.postMessage({ id, mode });
      });
    } finally {
      worker.terminate();
    }
  },
  async crashInput(input: string, phase: StorageBoundary) {
    const file = source(input),
      manifest = await prepareManifest(file, new AbortController().signal, () => {});
    const worker = new Worker(new URL('./storage-fault-worker.ts', import.meta.url), {
        type: 'module'
      }),
      client = new OpfsClient(() => worker);
    let reached!: () => void;
    const observed = new Promise<void>(resolve => (reached = resolve));
    worker.addEventListener('message', event => {
      if (event.data.testBoundary === phase) reached();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await client.create(manifest);
      await commitInput(client, file, manifest.transferId, 0);
      worker.postMessage({ testPauseAt: phase });
      const pending = commitInput(client, file, manifest.transferId, 1).catch(
        error => (error as Error).message
      );
      await Promise.race([
        observed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Crash boundary not reached')), 10000);
        })
      ]);
      client.dispose();
      await pending;
      this.storage?.dispose();
      this.storage = new OpfsClient();
      return this.storage.recover(manifest.transferId);
    } finally {
      if (timer) clearTimeout(timer);
      client.dispose();
    }
  },
  async quotaInput(input: string) {
    const file = source(input),
      manifest = await prepareManifest(file, new AbortController().signal, () => {});
    const worker = new Worker(new URL('./storage-fault-worker.ts', import.meta.url), {
        type: 'module'
      }),
      client = new OpfsClient(() => worker);
    try {
      await client.create(manifest);
      await commitInput(client, file, manifest.transferId, 0);
      worker.postMessage({ testQuotaAt: 1048576 });
      let code = '';
      try {
        await commitInput(client, file, manifest.transferId, 1);
      } catch (error) {
        code = (error as Error).message;
      }
      const record = await client.get(manifest.transferId);
      return { code, record };
    } finally {
      client.dispose();
    }
  }
};
