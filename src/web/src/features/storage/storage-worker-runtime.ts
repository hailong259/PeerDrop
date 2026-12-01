import { DurableStorage } from './storage-engine';
import { IndexedDbJournal } from './journal';
import { browserStorageIo, probeSyncStorage } from './opfs-io';
import {
  StorageError,
  type StorageBoundary,
  type StorageIo,
  type StorageWorkerRequest,
  type StorageWorkerResponse
} from './storage-types';
import { createStreamingHasher, type StreamingHasher } from '../transfer/streaming-hasher';

type WorkerScope = {
  onmessage: ((event: MessageEvent<StorageWorkerRequest>) => void) | null;
  postMessage: (message: StorageWorkerResponse) => void;
};

async function dispatchStorageOp(
  store: DurableStorage,
  request: StorageWorkerRequest,
  hashers: Map<string, { hasher: StreamingHasher; nextIndex: number }>,
  disposeHasher: (id: unknown) => void
): Promise<unknown> {
  switch (request.op) {
    case 'probe':
      return probeSyncStorage();
    case 'create': {
      const value = await store.create(...request.args);
      const transferId = value.manifest.transferId;
      if (transferId) {
        disposeHasher(transferId);
        hashers.set(transferId, { hasher: createStreamingHasher(), nextIndex: 0 });
      }
      return value;
    }
    case 'commitBlock': {
      const [id, index, bytes, expected] = request.args;
      const value = await store.commitBlock(id, index, bytes, expected);
      const state = hashers.get(id);
      if (state && state.nextIndex === index) {
        state.hasher.update(bytes);
        state.nextIndex = index + 1;
      }
      return value;
    }
    case 'verify': {
      const [id, expected, computed] = request.args;
      let resolved = computed;
      const state = hashers.get(id);
      if (resolved === undefined && state) {
        const rec = await store.get(id);
        if (
          rec &&
          state.nextIndex === rec.checkpoint.nextBlockIndex &&
          rec.checkpoint.durableOffset === rec.manifest.size
        ) {
          resolved = state.hasher.digest();
        }
      }
      disposeHasher(id);
      return store.verify(id, expected, resolved);
    }
    case 'recover':
      disposeHasher(request.args[0]);
      return store.recover(...request.args);
    case 'getFile':
      return store.getFile(...request.args);
    case 'get':
      return store.get(...request.args);
    case 'setStage':
      return store.setStage(...request.args);
    case 'markSaved':
      return store.markSaved(...request.args);
    case 'list':
      return store.list();
    case 'close':
      disposeHasher(request.args[0]);
      return store.close(...request.args);
    case 'discard':
      disposeHasher(request.args[0]);
      return store.discard(...request.args);
    default:
      throw new StorageError('STORAGE_REQUEST_INVALID');
  }
}

export function startStorageWorker(
  scope: WorkerScope,
  boundary?: (name: StorageBoundary) => void | Promise<void>,
  io: StorageIo = browserStorageIo()
) {
  const journal = new IndexedDbJournal(),
    store = new DurableStorage(io, journal, boundary, bufferBytes =>
      scope.postMessage({ type: 'storage-buffer', bufferBytes })
    );
  let chain = Promise.resolve();
  const hashers = new Map<string, { hasher: StreamingHasher; nextIndex: number }>();
  const disposeHasher = (id: unknown) => {
    if (typeof id !== 'string') return;
    const entry = hashers.get(id);
    if (entry) {
      hashers.delete(id);
      entry.hasher.destroy();
    }
  };

  scope.onmessage = event => {
    const request = event.data;
    if (!request || !Number.isSafeInteger(request.id) || !Array.isArray(request.args)) return;
    chain = chain
      .then(async () => {
        try {
          const value = await dispatchStorageOp(store, request, hashers, disposeHasher);
          scope.postMessage({ id: request.id, value });
        } catch (error) {
          const code =
            error instanceof StorageError
              ? error.code
              : (error as Error).name === 'QuotaExceededError'
                ? 'STORAGE_QUOTA_EXCEEDED'
                : (error as Error).name === 'NotFoundError'
                  ? 'PARTIAL_FILE_MISSING'
                  : 'STORAGE_FAILED';
          scope.postMessage({ id: request.id, error: code });
        }
      })
      .catch(() => {});
  };
}
