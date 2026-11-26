import { DurableStorage } from './storage-engine';
import { IndexedDbJournal } from './journal';
import { browserStorageIo, probeSyncStorage } from './opfs-io';
import {
  StorageError,
  type StorageBoundary,
  type StoragePort,
  type StorageIo
} from './storage-types';
import { createStreamingHasher, type StreamingHasher } from '../transfer/streaming-hasher';
type WorkerScope = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown) => void;
};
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
  type StorageOperation = Exclude<
    keyof StoragePort,
    'onBuffer' | 'interrupt' | 'handlesStreamingHash'
  >;
  const methods = new Set<StorageOperation>([
    'create',
    'commitBlock',
    'recover',
    'verify',
    'getFile',
    'get',
    'setStage',
    'markSaved',
    'list',
    'close',
    'discard'
  ]);
  scope.onmessage = event => {
    const request = event.data;
    if (!request || !Number.isSafeInteger(request.id) || !Array.isArray(request.args)) return;
    chain = chain
      .then(async () => {
        try {
          let value: unknown;
          if (request.op === 'probe') value = await probeSyncStorage();
          else {
            if (!methods.has(request.op)) throw new StorageError('STORAGE_REQUEST_INVALID');
            const op = request.op as StorageOperation;
            if (op === 'create') {
              value = await store.create(...(request.args as Parameters<StoragePort['create']>));
              const transferId = (value as { manifest?: { transferId?: string } })?.manifest
                ?.transferId;
              if (transferId) {
                disposeHasher(transferId);
                hashers.set(transferId, { hasher: createStreamingHasher(), nextIndex: 0 });
              }
            } else if (op === 'commitBlock') {
              const [id, index, bytes, expected] = request.args as Parameters<
                StoragePort['commitBlock']
              >;
              value = await store.commitBlock(id, index, bytes, expected);
              const state = hashers.get(id);
              if (state && state.nextIndex === index) {
                state.hasher.update(bytes);
                state.nextIndex = index + 1;
              }
            } else if (op === 'verify') {
              const [id, expected, computed] = request.args as Parameters<StoragePort['verify']>;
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
              value = await store.verify(id, expected, resolved);
            } else {
              if (op === 'recover' || op === 'close' || op === 'discard')
                disposeHasher(request.args[0]);
              const method = store[op] as (...args: unknown[]) => Promise<unknown>;
              value = await method.apply(store, request.args);
            }
          }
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
