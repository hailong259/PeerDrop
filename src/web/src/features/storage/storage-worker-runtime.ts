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

type WorkerScope = {
  onmessage: ((event: MessageEvent<StorageWorkerRequest>) => void) | null;
  postMessage: (message: StorageWorkerResponse) => void;
};

async function dispatchStorageOp(
  store: DurableStorage,
  request: StorageWorkerRequest
): Promise<unknown> {
  switch (request.op) {
    case 'probe':
      return probeSyncStorage();
    case 'create':
      return store.create(...request.args);
    case 'commitBlock':
      return store.commitBlock(...request.args);
    case 'verify':
      return store.verify(...request.args);
    case 'recover':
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
      return store.close(...request.args);
    case 'discard':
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

  scope.onmessage = event => {
    const request = event.data;
    if (!request || !Number.isSafeInteger(request.id) || !Array.isArray(request.args)) return;
    chain = chain
      .then(async () => {
        try {
          const value = await dispatchStorageOp(store, request);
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
