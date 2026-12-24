import { DurableStorage } from './storage-engine';
import { IndexedDbJournal } from './journal';
import { browserStorageIo, probeSyncStorage } from './opfs-io';
import {
  StorageError,
  type JournalPort,
  type PipelinedCommit,
  type StorageBoundary,
  type StorageIo,
  type StorageWorkerRequest,
  type StorageWorkerResponse
} from './storage-types';

type WorkerScope = {
  onmessage: ((event: MessageEvent<StorageWorkerRequest>) => void) | null;
  postMessage: (message: StorageWorkerResponse) => void;
};

/** Maps a thrown value to the error code posted back to the client. */
export function storageErrorCode(error: unknown) {
  if (error instanceof StorageError) return error.code;
  const name = (error as Error | null | undefined)?.name;
  if (name === 'QuotaExceededError') return 'STORAGE_QUOTA_EXCEEDED';
  if (name === 'NotFoundError') return 'PARTIAL_FILE_MISSING';
  return 'STORAGE_FAILED';
}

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
    case 'setRemoteActor':
      return store.setRemoteActor(...request.args);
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
  io: StorageIo = browserStorageIo(),
  journal: JournalPort = new IndexedDbJournal()
) {
  const store = new DurableStorage(io, journal, boundary, bufferBytes =>
    scope.postMessage({ type: 'storage-buffer', bufferBytes })
  );
  let chain = Promise.resolve();

  const respond = (id: number, value: unknown) => scope.postMessage({ id, value }),
    respondError = (id: number, error: unknown) =>
      scope.postMessage({ id, error: storageErrorCode(error) });

  scope.onmessage = event => {
    const request = event.data;
    if (!request || !Number.isSafeInteger(request.id) || !Array.isArray(request.args)) return;
    chain = chain
      .then(async () => {
        if (request.op === 'commitBlock') {
          // Stage A runs on the serial chain. The response waits for the journal transaction
          // (stage B), so the next block's stage A overlaps it. `committed` also rejects when
          // stage A fails, so it alone reports the outcome; `written` only gates the chain.
          let commit: PipelinedCommit;
          try {
            commit = store.beginCommit(...request.args);
          } catch (error) {
            respondError(request.id, error);
            return;
          }
          const { written, committed } = commit;
          committed.then(
            value => respond(request.id, value),
            (error: unknown) => respondError(request.id, error)
          );
          await written.catch(() => {});
          return;
        }
        try {
          respond(request.id, await dispatchStorageOp(store, request));
        } catch (error) {
          respondError(request.id, error);
        }
      })
      .catch(() => {});
  };
}
