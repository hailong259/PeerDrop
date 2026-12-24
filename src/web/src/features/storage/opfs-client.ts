import type { FileManifest, TransferStage } from '../transfer/protocol-types';
import type {
  Checkpoint,
  CreateTransferOptions,
  StoragePort,
  StorageWorkerArgs,
  StorageWorkerOperation,
  StorageWorkerRequest,
  StorageWorkerResponse,
  TransferRecord
} from './storage-types';
import { StorageError } from './storage-types';
export class OpfsClient implements StoragePort {
  readonly handlesStreamingHash = false;
  async interrupt(id: string): Promise<void> {
    if (this.disposed) throw new StorageError('STORAGE_CLOSED');
    this.worker.terminate();
    for (const pending of this.pending.values())
      pending.reject(new StorageError('STORAGE_INTERRUPTED'));
    this.pending.clear();
    for (const listener of this.bufferListeners) listener(0);
    try {
      this.worker = this.createWorker();
      this.attach(this.worker);
    } catch {
      this.disposed = true;
      throw new StorageError('STORAGE_WORKER_FAILED');
    }
    // Worker.terminate has no completion event. Acquiring and releasing the
    // same Web Lock is the native barrier for its previous lease's release.
    if (typeof navigator !== 'undefined' && navigator.locks)
      await navigator.locks.request(
        `peerdrop-transfer:${id}`,
        { signal: AbortSignal.timeout(5000) },
        async () => {}
      );
  }
  private worker: Worker;
  private nextId = 0;
  private disposed = false;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  private bufferListeners = new Set<(bytes: number) => void>();
  constructor(
    private createWorker = () =>
      new Worker(new URL('./opfs-worker.ts', import.meta.url), { type: 'module' })
  ) {
    this.worker = createWorker();
    this.attach(this.worker);
  }
  private attach(worker: Worker) {
    worker.onmessage = (event: MessageEvent<StorageWorkerResponse>) => {
      if (this.disposed || this.worker !== worker) return;
      const data = event.data;
      if (!data) return;
      if ('type' in data && data.type === 'storage-buffer') {
        for (const listener of this.bufferListeners) listener(data.bufferBytes);
        return;
      }
      if (!('id' in data)) return;
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      if ('error' in data && data.error) pending.reject(new StorageError(data.error));
      else if ('value' in data) pending.resolve(data.value);
    };
    worker.onerror = () => {
      if (this.worker === worker) this.dispose('STORAGE_WORKER_FAILED');
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) this.dispose('STORAGE_WORKER_FAILED');
    };
  }
  private call<T, Op extends StorageWorkerOperation>(
    op: Op,
    args: StorageWorkerArgs<Op>,
    transfer: Transferable[] = []
  ): Promise<T> {
    if (this.disposed) return Promise.reject(new StorageError('STORAGE_CLOSED'));
    if (this.pending.size >= 8) return Promise.reject(new StorageError('STORAGE_QUEUE_LIMIT'));
    const id = ++this.nextId;
    const message: StorageWorkerRequest = { id, op, args } as StorageWorkerRequest;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      try {
        this.worker.postMessage(message, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  probe() {
    return this.call<{ opfs: boolean; syncAccessHandle: boolean }, 'probe'>('probe', []);
  }
  onBuffer(listener: (bytes: number) => void) {
    this.bufferListeners.add(listener);
    return () => {
      this.bufferListeners.delete(listener);
    };
  }
  create(manifest: FileManifest, options?: CreateTransferOptions) {
    return this.call<TransferRecord, 'create'>(
      'create',
      options === undefined ? [manifest] : [manifest, options]
    );
  }
  commitBlock(id: string, index: number, bytes: Uint8Array, hash: string) {
    if (bytes.length > 1048576) return Promise.reject(new StorageError('STORAGE_BLOCK_INVALID'));
    // This boundary consumes its bounded buffer. A subview is copied once so
    // transferring it cannot detach unrelated application-owned bytes.
    const owned =
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength &&
      bytes.buffer instanceof ArrayBuffer
        ? bytes
        : new Uint8Array(bytes);
    return this.call<Checkpoint, 'commitBlock'>(
      'commitBlock',
      [id, index, owned, hash],
      [owned.buffer as ArrayBuffer]
    );
  }
  recover(id: string) {
    return this.call<TransferRecord, 'recover'>('recover', [id]);
  }
  verify(id: string, expectedSha256?: string, computedSha256?: string) {
    return this.call<boolean, 'verify'>('verify', [id, expectedSha256, computedSha256]);
  }
  getFile(id: string) {
    return this.call<File, 'getFile'>('getFile', [id]);
  }
  get(id: string) {
    return this.call<TransferRecord | null, 'get'>('get', [id]);
  }
  setStage(id: string, stage: TransferStage) {
    return this.call<TransferRecord, 'setStage'>('setStage', [id, stage]);
  }
  setRemoteActor(id: string, remoteActorId: string) {
    return this.call<TransferRecord, 'setRemoteActor'>('setRemoteActor', [id, remoteActorId]);
  }
  markSaved(id: string, savedFileName: string) {
    return this.call<TransferRecord, 'markSaved'>('markSaved', [id, savedFileName]);
  }
  list() {
    return this.call<TransferRecord[], 'list'>('list', []);
  }
  close(id: string) {
    return this.call<void, 'close'>('close', [id]);
  }
  discard(id: string) {
    return this.call<void, 'discard'>('discard', [id]);
  }
  dispose(code = 'STORAGE_CLOSED') {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.terminate();
    for (const pending of this.pending.values()) pending.reject(new StorageError(code));
    this.pending.clear();
    for (const listener of this.bufferListeners) listener(0);
    this.bufferListeners.clear();
  }
}
